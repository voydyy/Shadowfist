CREATE TABLE IF NOT EXISTS ranked_profiles (
  player_id VARCHAR(64) NOT NULL PRIMARY KEY,
  display_name VARCHAR(32) NOT NULL,
  rating INT NOT NULL DEFAULT 1000,
  wins INT NOT NULL DEFAULT 0,
  losses INT NOT NULL DEFAULT 0,
  last_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_ranked_leaderboard (rating DESC, wins DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ranked_matches (
  match_id CHAR(36) NOT NULL PRIMARY KEY,
  player1_id VARCHAR(64) NOT NULL,
  player2_id VARCHAR(64) NOT NULL,
  player1_rating_before INT NOT NULL,
  player2_rating_before INT NOT NULL,
  player1_report VARCHAR(64) NULL,
  player2_report VARCHAR(64) NULL,
  winner_id VARCHAR(64) NULL,
  status VARCHAR(24) NOT NULL,
  player1_rating_after INT NULL,
  player2_rating_after INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL,
  INDEX idx_ranked_match_players (player1_id, player2_id),
  INDEX idx_ranked_match_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
