CREATE TABLE IF NOT EXISTS `cloudflare_tunnel_routes` (
	`id` varchar(36) NOT NULL,
	`hostname` varchar(253) NOT NULL,
	`path` varchar(256),
	`service` varchar(512) NOT NULL,
	`no_tls_verify` boolean NOT NULL DEFAULT false,
	`http_host_header` varchar(253),
	`sort_order` int NOT NULL DEFAULT 0,
	`synced_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `cloudflare_tunnel_routes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `cf_tunnel_routes_sort_order_idx` ON `cloudflare_tunnel_routes` (`sort_order`);
--> statement-breakpoint
CREATE INDEX `cf_tunnel_routes_hostname_idx` ON `cloudflare_tunnel_routes` (`hostname`);
