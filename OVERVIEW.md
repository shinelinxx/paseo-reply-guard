Reply Guard is a lightweight companion plugin for Better Paseo that prevents opened conversations from slipping through the cracks when you forget to reply.

When a top-level agent finishes a turn, Reply Guard stays silent while the agent remains unread in Better Paseo's review column. Once you open the conversation and clear Paseo's native unread flag without replying or archiving, Reply Guard starts a quiet grace timer (default 10 minutes). If the conversation is still idle after the grace window, a fast read-only helper model evaluates the latest turns to distinguish genuine follow-ups (questions, decisions, approvals, blocked steps) from finished answers with polite endings. Only when a reply is genuinely needed does Reply Guard mark the agent unread again so it reappears in Better Paseo's review column, with an optional desktop notification.

It adds no sidebar item and no second task board. A compact composer pill above idle chats lets you mark unread immediately, snooze for 15m to 2h, dismiss as done for the current turn, or trigger an immediate AI check.

Requirements: Paseo 0.22.1 or newer, with at least one enabled provider for the helper classifier. State is stored locally under your Paseo data directory (`plugin-data/reply-guard/state.json`) and sent only to the provider you configure.
