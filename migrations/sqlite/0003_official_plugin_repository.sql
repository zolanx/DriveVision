DELETE FROM plugin_repository
WHERE id NOT IN (
  SELECT MIN(id)
  FROM plugin_repository
  GROUP BY lower(owner), lower(repo)
);
CREATE UNIQUE INDEX IF NOT EXISTS plugin_repository_owner_repo_idx
  ON plugin_repository (owner, repo);
INSERT INTO plugin_repository (owner, repo, url, created_at, updated_at)
SELECT 'zolanx', 'DriveVision-Plugins', 'https://github.com/zolanx/DriveVision-Plugins', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (
  SELECT 1 FROM plugin_repository
  WHERE lower(owner) = 'zolanx' AND lower(repo) = 'drivevision-plugins'
);
