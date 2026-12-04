import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { S3Service } from './s3.service';

describe('S3Service', () => {
  let service: S3Service;
  let mockSend: jest.Mock;

  beforeEach(async () => {
    const configValues: Record<string, string> = {
      AWS_REGION: 'ap-south-1',
      AWS_ACCESS_KEY_ID: 'test-key',
      AWS_SECRET_ACCESS_KEY: 'test-secret',
      AWS_S3_BUCKET: 'my-bucket',
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        S3Service,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => configValues[key]),
          },
        },
      ],
    }).compile();

    service = module.get<S3Service>(S3Service);
    mockSend = jest.fn();
    (service as any).s3Client = { send: mockSend };
  });

  describe('extractKeyFromUrl', () => {
    it('extracts key from virtual-hosted S3 URL with region', () => {
      expect(
        service.extractKeyFromUrl(
          'https://my-bucket.s3.ap-south-1.amazonaws.com/products/abc.png',
        ),
      ).toBe('products/abc.png');
    });

    it('extracts and decodes key from virtual-hosted S3 URL without region', () => {
      expect(
        service.extractKeyFromUrl(
          'https://my-bucket.s3.amazonaws.com/uploads/product/my%20image.png',
        ),
      ).toBe('uploads/product/my image.png');
    });

    it('extracts key from path-style S3 URL', () => {
      expect(
        service.extractKeyFromUrl(
          'https://s3.ap-south-1.amazonaws.com/my-bucket/products/abc.png',
        ),
      ).toBe('products/abc.png');
    });

    it('extracts key from s3:// URI', () => {
      expect(service.extractKeyFromUrl('s3://my-bucket/products/abc.png')).toBe(
        'products/abc.png',
      );
    });

    it('returns null for another S3 bucket', () => {
      expect(
        service.extractKeyFromUrl(
          'https://other-bucket.s3.ap-south-1.amazonaws.com/products/abc.png',
        ),
      ).toBeNull();
    });

    it('returns null for non-S3 external URLs', () => {
      expect(
        service.extractKeyFromUrl('https://cdn.example.com/products/abc.png'),
      ).toBeNull();
      expect(service.extractKeyFromUrl('')).toBeNull();
      expect(service.extractKeyFromUrl('not-a-url')).toBeNull();
    });
  });

  describe('deleteFileByUrl', () => {
    it('skips S3 calls for non-S3 URLs', async () => {
      const deleted = await service.deleteFileByUrl(
        'https://example.com/image.png',
      );

      expect(deleted).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('returns false without deleting when S3 object returns 404 NotFound', async () => {
      mockSend.mockRejectedValueOnce({
        name: 'NotFound',
        $metadata: { httpStatusCode: 404 },
      });

      const deleted = await service.deleteFileByUrl(
        'https://my-bucket.s3.ap-south-1.amazonaws.com/products/missing.png',
      );

      expect(deleted).toBe(false);
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(mockSend.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    });

    it('deletes object when HeadObject confirms it exists in S3', async () => {
      mockSend.mockResolvedValue({});

      const deleted = await service.deleteFileByUrl(
        'https://my-bucket.s3.ap-south-1.amazonaws.com/products/old.png',
      );

      expect(deleted).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(mockSend.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
      expect(mockSend.mock.calls[1][0]).toBeInstanceOf(DeleteObjectCommand);
      expect(mockSend.mock.calls[1][0].input).toEqual({
        Bucket: 'my-bucket',
        Key: 'products/old.png',
      });
    });

    it('still deletes object if HeadObject returns 403 AccessDenied', async () => {
      mockSend
        .mockRejectedValueOnce({
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 },
        })
        .mockResolvedValueOnce({});

      const deleted = await service.deleteFileByUrl(
        'https://my-bucket.s3.ap-south-1.amazonaws.com/products/old.png',
      );

      expect(deleted).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(mockSend.mock.calls[1][0]).toBeInstanceOf(DeleteObjectCommand);
    });
  });

  describe('deleteMultipleFilesByUrls', () => {
    it('deduplicates URLs and deletes valid S3 objects', async () => {
      mockSend.mockResolvedValue({});

      await service.deleteMultipleFilesByUrls([
        'https://my-bucket.s3.ap-south-1.amazonaws.com/products/1.png',
        'https://my-bucket.s3.ap-south-1.amazonaws.com/products/1.png',
        'https://example.com/external.png',
      ]);

      // Only 1 unique S3 URL -> 1 HeadObject + 1 DeleteObject
      expect(mockSend).toHaveBeenCalledTimes(2);
    });
  });
});
