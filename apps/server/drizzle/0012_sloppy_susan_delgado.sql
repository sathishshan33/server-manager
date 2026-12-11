CREATE TABLE `project_group_members` (
	`id` varchar(36) NOT NULL,
	`group_id` varchar(36) NOT NULL,
	`project_id` varchar(36) NOT NULL,
	`sort_order` int NOT NULL DEFAULT 0,
	CONSTRAINT `project_group_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `project_group_members_group_project_unique` UNIQUE(`group_id`,`project_id`)
);
--> statement-breakpoint
CREATE TABLE `project_groups` (
	`id` varchar(36) NOT NULL,
	`name` varchar(120) NOT NULL,
	`description` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `project_groups_id` PRIMARY KEY(`id`),
	CONSTRAINT `project_groups_name_unique` UNIQUE(`name`)
);
--> statement-breakpoint
ALTER TABLE `project_group_members` ADD CONSTRAINT `project_group_members_group_id_project_groups_id_fk` FOREIGN KEY (`group_id`) REFERENCES `project_groups`(`id`) ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE `project_group_members` ADD CONSTRAINT `project_group_members_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX `project_group_members_group_order_idx` ON `project_group_members` (`group_id`,`sort_order`);