-- Which tools the bot is given, as JSON ({"only", "allow", "exclude"}); none for every tool.
ALTER TABLE bots ADD COLUMN tool_selection TEXT;
