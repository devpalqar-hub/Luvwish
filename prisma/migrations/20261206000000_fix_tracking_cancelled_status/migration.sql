-- Older versions of the cancel-order flow stored 'cancelled' in TrackingDetail.status.
-- That value is no longer part of the TrackingStatus enum, which makes Prisma fail
-- when reading those rows. Cancellations are now tracked as 'returned'.
UPDATE `TrackingDetail` SET `status` = 'returned' WHERE `status` = 'cancelled';

-- Align the column with the enum in schema.prisma (idempotent).
ALTER TABLE `TrackingDetail` MODIFY `status` ENUM('order_placed', 'processing', 'ready_to_ship', 'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'failed_delivery', 'return_processing', 'returned') NOT NULL DEFAULT 'order_placed';
