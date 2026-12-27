ALTER TABLE `projects` ADD `backup_files` longtext;
--> statement-breakpoint
UPDATE `projects` SET `backup_files` = '[]' WHERE `backup_files` IS NULL;
--> statement-breakpoint
ALTER TABLE `projects` MODIFY `backup_files` longtext NOT NULL;
