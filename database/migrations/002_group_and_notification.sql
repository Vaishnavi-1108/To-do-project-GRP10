-- Additive migration for Task 3:
-- 1. Optional group_name column on users (preserves existing users with NULL)
-- 2. notifications table (supports 'all', 'group', or 'user' targets)
-- 3. notification_reads table (per-user read tracking)

ALTER TABLE users ADD COLUMN IF NOT EXISTS group_name VARCHAR(50);

CREATE INDEX IF NOT EXISTS users_group_name_lower_idx
    ON users (LOWER(TRIM(group_name)))
    WHERE group_name IS NOT NULL;

CREATE TABLE IF NOT EXISTS notifications (
    id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title          VARCHAR(150) NOT NULL CHECK (LENGTH(TRIM(title)) > 0),
    message        TEXT         NOT NULL CHECK (LENGTH(TRIM(message)) > 0),
    target_type    VARCHAR(10)  NOT NULL CHECK (target_type IN ('all', 'group', 'user')),
    target_group   VARCHAR(50),
    target_user_id INTEGER      REFERENCES users (id) ON DELETE CASCADE,
    created_by     INTEGER      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CHECK (
        (target_type = 'all'   AND target_group IS NULL AND target_user_id IS NULL) OR
        (target_type = 'group' AND target_group IS NOT NULL AND LENGTH(TRIM(target_group)) > 0 AND target_user_id IS NULL) OR
        (target_type = 'user'  AND target_user_id IS NOT NULL AND target_group IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS notifications_created_at_idx
    ON notifications (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS notifications_target_group_idx
    ON notifications (LOWER(TRIM(target_group)))
    WHERE target_type = 'group';

CREATE INDEX IF NOT EXISTS notifications_target_user_id_idx
    ON notifications (target_user_id)
    WHERE target_type = 'user';

CREATE TABLE IF NOT EXISTS notification_reads (
    notification_id INTEGER     NOT NULL REFERENCES notifications (id) ON DELETE CASCADE,
    user_id         INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    read_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (notification_id, user_id)
);

CREATE INDEX IF NOT EXISTS notification_reads_user_id_idx
    ON notification_reads (user_id);
