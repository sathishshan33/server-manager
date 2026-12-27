ALTER TABLE `projects` ADD `runners` longtext;
--> statement-breakpoint
UPDATE `projects` SET `runners` = '[]' WHERE `runners` IS NULL;
--> statement-breakpoint
ALTER TABLE `projects` MODIFY `runners` longtext NOT NULL;
--> statement-breakpoint
ALTER TABLE `process_sessions` ADD `runner_id` varchar(36);
--> statement-breakpoint
CREATE INDEX `process_sessions_project_runner_idx` ON `process_sessions` (`project_id`, `runner_id`, `started_at`);
