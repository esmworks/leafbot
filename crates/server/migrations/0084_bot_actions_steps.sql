-- A step's title is written beside the line its start wrote, found by the chat and the engine's id of the step.
CREATE INDEX bot_actions_step ON bot_actions (chat, step) WHERE step IS NOT NULL;
