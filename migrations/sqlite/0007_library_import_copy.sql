ALTER TABLE library_import_item ADD COLUMN target_file_id TEXT NOT NULL DEFAULT '';
ALTER TABLE library_import_item ADD COLUMN copy_started INTEGER NOT NULL DEFAULT 0;
ALTER TABLE library_import_item ADD COLUMN source_deleted INTEGER NOT NULL DEFAULT 0;
