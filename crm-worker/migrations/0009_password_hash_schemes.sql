-- Record the algorithm used for each password hash so new scrypt credentials
-- can coexist with legacy PBKDF2 credentials without misinterpreting the hash.
ALTER TABLE crm_users ADD COLUMN password_scheme TEXT NOT NULL DEFAULT 'pbkdf2_sha256'
  CHECK (password_scheme IN ('pbkdf2_sha256', 'scrypt_v1'));
