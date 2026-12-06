-- T-309 (PRD AI-008): AI first responder and handoff. `ai_stopped_at` = when the conversation was
-- handed to a human by the AI (customer asked, opted out, or the AI could not answer); once set the
-- AI never answers in this conversation again, also after a close and reopen.
ALTER TABLE chnl.conversation ADD COLUMN ai_stopped_at timestamptz;
