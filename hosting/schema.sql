CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, password TEXT);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT REFERENCES users(id), expires INTEGER);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS bills(code TEXT PRIMARY KEY, owner TEXT REFERENCES users(id), title TEXT, state TEXT, version INTEGER DEFAULT 0, updated INTEGER);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS members(code TEXT REFERENCES bills(code), user TEXT REFERENCES users(id), PRIMARY KEY(code,user));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS members_by_user ON members(user);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS auth_limits(ip TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(ip,window));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS auth_limits_by_window ON auth_limits(window);
