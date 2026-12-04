import {
  Injectable,
  InternalServerErrorException,
  BadRequestException,
} from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { ConfigService } from '@nestjs/config';
import { v4 as uuidv4 } from 'uuid';
import { UploadResponseDto } from './dto/upload-response.dto';

@Injectable()
export class S3Service {
  private s3Client: S3Client;
  private bucket: string;

  constructor(private readonly configService: ConfigService) {
    this.s3Client = new S3Client({
      region: this.configService.get<string>('AWS_REGION'),
      credentials: {
        accessKeyId: this.configService.get<string>('AWS_ACCESS_KEY_ID'),
        secretAccessKey: this.configService.get<string>('AWS_SECRET_ACCESS_KEY'),
      },
    });
    this.bucket = this.configService.get<string>('AWS_S3_BUCKET');
  }

  /**
   * Upload a single file to S3
   */
  async uploadFile(
    file: Express.Multer.File,
    folder: string = 'uploads',
  ): Promise<UploadResponseDto> {
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    // Validate file size (e.g., max 5MB)
    const maxSize = 5 * 1024 * 1024; // 5MB
    if (file.size > maxSize) {
      throw new BadRequestException('File size exceeds 5MB limit');
    }

    // Validate file type (images only)
    const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException('Only image files are allowed (JPEG, PNG, GIF, WebP)');
    }

    const fileExtension = file.originalname.split('.').pop();
    const fileName = `${folder}/${uuidv4()}.${fileExtension}`;

    try {
      const upload = new Upload({
        client: this.s3Client,
        params: {
          Bucket: this.bucket,
          Key: fileName,
          Body: file.buffer,
          ContentType: file.mimetype,
          ACL: 'public-read', // Make file publicly accessible
        },
      });

      await upload.done();

      const fileUrl = `https://${this.bucket}.s3.${this.configService.get<string>('AWS_REGION')}.amazonaws.com/${fileName}`;

      return {
        url: fileUrl,
        key: fileName,
        bucket: this.bucket,
        filename: file.originalname,
      };
    } catch (error) {
      throw new InternalServerErrorException(
        `Failed to upload file: ${error.message}`,
      );
    }
  }

  /**
   * Upload multiple files to S3
   */
  async uploadMultipleFiles(
    files: Express.Multer.File[],
    folder: string = 'uploads',
  ): Promise<UploadResponseDto[]> {
    if (!files || files.length === 0) {
      throw new BadRequestException('No files provided');
    }

    const uploadPromises = files.map((file) => this.uploadFile(file, folder));
    return Promise.all(uploadPromises);
  }

  /**
   * Delete a file from S3
   */
  async deleteFile(key: string): Promise<void> {
    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });

      await this.s3Client.send(command);
    } catch (error) {
      throw new InternalServerErrorException(
        `Failed to delete file: ${error.message}`,
      );
    }
  }

  /**
   * Delete multiple files from S3
   */
  async deleteMultipleFiles(keys: string[]): Promise<void> {
    const deletePromises = keys.map((key) => this.deleteFile(key));
    await Promise.all(deletePromises);
  }

  /**
   * Extract the S3 object key from an Amazon S3 URL if it targets this bucket.
   * Returns null for non-S3 URLs or URLs belonging to another bucket.
   */
  extractKeyFromUrl(url: string): string | null {
    if (!url || typeof url !== 'string') {
      return null;
    }

    const trimmed = url.trim();
    if (!trimmed) {
      return null;
    }

    if (trimmed.startsWith('s3://')) {
      const withoutScheme = trimmed.slice('s3://'.length);
      const slashIndex = withoutScheme.indexOf('/');
      if (slashIndex === -1) return null;
      const urlBucket = withoutScheme.slice(0, slashIndex);
      const key = decodeURIComponent(withoutScheme.slice(slashIndex + 1));
      if (this.bucket && urlBucket !== this.bucket) return null;
      return key || null;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    const hostname = parsed.hostname.toLowerCase();
    const pathname = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
    if (!pathname) {
      return null;
    }

    // Virtual-hosted style: <bucket>.s3.<region>.amazonaws.com/<key> or <bucket>.s3.amazonaws.com/<key>
    const virtualHostMatch = hostname.match(
      /^(.+)\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/,
    );
    if (virtualHostMatch) {
      const urlBucket = virtualHostMatch[1];
      if (this.bucket && urlBucket !== this.bucket) {
        return null;
      }
      return pathname;
    }

    // Path style: s3.<region>.amazonaws.com/<bucket>/<key> or s3.amazonaws.com/<bucket>/<key>
    const pathStyleMatch = hostname.match(
      /^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/,
    );
    if (pathStyleMatch) {
      const slashIndex = pathname.indexOf('/');
      if (slashIndex === -1) return null;
      const urlBucket = pathname.slice(0, slashIndex);
      const key = pathname.slice(slashIndex + 1);
      if (this.bucket && urlBucket !== this.bucket) {
        return null;
      }
      return key || null;
    }

    return null;
  }

  /**
   * Check whether an object key exists in the configured S3 bucket.
   * Returns true if HeadObject succeeds or returns 403 (e.g. DeleteObject-only IAM permissions),
   * and false if the object does not exist (404 / NoSuchKey / NotFound).
   */
  async isObjectPresent(key: string): Promise<boolean> {
    try {
      await this.s3Client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      return true;
    } catch (error: any) {
      const statusCode = error?.$metadata?.httpStatusCode;
      if (
        statusCode === 404 ||
        error?.name === 'NotFound' ||
        error?.name === 'NoSuchKey'
      ) {
        return false;
      }
      if (statusCode === 403 || error?.name === 'AccessDenied') {
        return true;
      }
      throw new InternalServerErrorException(
        `Failed to check S3 object presence: ${error.message}`,
      );
    }
  }

  /**
   * Delete an image from S3 if the URL points to an existing object in this S3 bucket.
   */
  async deleteFileByUrl(url: string): Promise<boolean> {
    const key = this.extractKeyFromUrl(url);
    if (!key) {
      return false;
    }

    const exists = await this.isObjectPresent(key);
    if (!exists) {
      return false;
    }

    await this.deleteFile(key);
    return true;
  }

  /**
   * Delete multiple images from S3 by URL, skipping non-S3 or non-existent objects.
   */
  async deleteMultipleFilesByUrls(urls: string[]): Promise<void> {
    const uniqueUrls = Array.from(new Set(urls.filter(Boolean)));
    await Promise.all(uniqueUrls.map((url) => this.deleteFileByUrl(url)));
  }

  /**
   * Get a file URL from S3
   */
  getFileUrl(key: string): string {
    return `https://${this.bucket}.s3.${this.configService.get<string>('AWS_REGION')}.amazonaws.com/${key}`;
  }
}
