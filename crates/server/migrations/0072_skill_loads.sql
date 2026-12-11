-- Each time a bot's agent loaded a skill, for the usage report: its name and the tokens its SKILL.md is thought to
-- take (its size over four; none when the file was not found).
CREATE TABLE skill_loads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    bot TEXT NOT NULL,
    person TEXT NOT NULL,
    skill TEXT NOT NULL,
    tokens INTEGER
);
CREATE INDEX skill_loads_at ON skill_loads (at);
