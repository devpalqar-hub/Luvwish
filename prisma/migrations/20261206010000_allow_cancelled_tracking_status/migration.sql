-- Admins can set a tracking status of 'cancelled', so it is a valid TrackingStatus again.
ALTER TABLE `TrackingDetail` MODIFY `status` ENUM('order_placed', 'processing', 'ready_to_ship', 'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'failed_delivery', 'return_processing', 'returned', 'cancelled') NOT NULL DEFAULT 'order_placed';
