CREATE TABLE recipe_installations (
  credential_hash CHAR(64) PRIMARY KEY,
  scope_key VARCHAR(160) NOT NULL
);

CREATE INDEX recipe_installations_scope_idx ON recipe_installations (scope_key);

CREATE TABLE recipe_request_limits (
  bucket TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

CREATE INDEX recipe_request_limits_window_idx ON recipe_request_limits (window_start);
CREATE INDEX recipes_scope_page_idx ON recipes (created_by_scope, created_at DESC, id);

CREATE TABLE recipe_catalog_version (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  version TEXT NOT NULL
);
