-- How hard the bot's model thinks (low, medium, high, xhigh, max); none leaves it to the model.
ALTER TABLE bots ADD COLUMN effort TEXT;
