ALTER TABLE `project_groups` ADD `sort_order` int DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE INDEX `project_groups_sort_order_idx` ON `project_groups` (`sort_order`);
--> statement-breakpoint
ALTER TABLE `projects` ADD `manual_executions` longtext;
--> statement-breakpoint
UPDATE `projects` SET `manual_executions` = '[]' WHERE `manual_executions` IS NULL;
--> statement-breakpoint
ALTER TABLE `projects` MODIFY `manual_executions` longtext NOT NULL;
