CREATE TABLE IF NOT EXISTS plugin_repository (
  id BIGSERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  url TEXT NOT NULL,
  index_json TEXT,
  fetched_at TIMESTAMPTZ,
  fetch_error TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
DELETE FROM plugin_repository
WHERE id NOT IN (
  SELECT MIN(id)
  FROM plugin_repository
  GROUP BY lower(owner), lower(repo)
);
CREATE UNIQUE INDEX IF NOT EXISTS plugin_repository_owner_repo_idx
  ON plugin_repository (owner, repo);
INSERT INTO plugin_repository (owner, repo, url, created_at, updated_at)
SELECT 'zolanx', 'DriveVision-Plugins', 'https://github.com/zolanx/DriveVision-Plugins', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM plugin_repository
  WHERE lower(owner) = 'zolanx' AND lower(repo) = 'drivevision-plugins'
);
