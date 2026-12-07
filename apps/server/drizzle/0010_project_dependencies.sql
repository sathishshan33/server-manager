ALTER TABLE `projects` ADD `dependencies` longtext;
--> statement-breakpoint
UPDATE `projects` SET `dependencies` = '[]' WHERE `dependencies` IS NULL;
--> statement-breakpoint
ALTER TABLE `projects` MODIFY `dependencies` longtext NOT NULL;
