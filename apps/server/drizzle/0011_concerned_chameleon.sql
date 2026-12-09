CREATE TABLE `firewall_audit_logs` (
	`id` varchar(36) NOT NULL,
	`actor` varchar(120) NOT NULL,
	`action` varchar(64) NOT NULL,
	`backend` varchar(32) NOT NULL,
	`summary` varchar(512) NOT NULL,
	`warnings` longtext NOT NULL,
	`snapshot_before` longtext,
	`restored_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `firewall_audit_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `firewall_audit_created_at_idx` ON `firewall_audit_logs` (`created_at`);