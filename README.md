# Paseo Reply Guard（回复哨兵）

A lightweight, zero-overlap companion plugin for [Better Paseo](https://github.com/RoundRedDot/better-paseo) on [Paseo](https://paseo.sh).

## What it solves

In Better Paseo's **Tasks** board, clicking open an agent tab clears Paseo's native unread (`attention`) flag, moving the card from **Review (待查看)** into **Done (已完成)** even if you only glanced at it and forgot to reply.

**Reply Guard** keeps Better Paseo as your single task board (no sidebar clutter, no second board):

1. **Lazy observation (0 wasted tokens)**: When a turn finishes and you open the chat without replying, archiving, closing the tab, or clicking Better Paseo's "Mark as read", Reply Guard waits a configurable grace window (default 10 minutes).
2. **Local Provider LLM check**: After the grace window, it uses your locally configured Paseo provider (e.g. a fast Flash/Mini model, no extra API keys) to check whether the last turn genuinely needs your reply/decision vs. being a completed answer with a polite ending.
3. **Auto-recall back to Better Paseo "待查看"**: If a reply is truly needed, it marks the agent unread (`markAgentUnread`) so the card bounces right back to Better Paseo's Review column, with an optional desktop notification.
4. **Repeated recall (0 extra tokens)**: If you reopen a recalled task and forget again, it reuses the cached verdict and recalls again after the grace window — until you reply, archive, close the tab, explicitly click "Mark as read" (`U`) in Better Paseo, or click "本轮无需回复" in the composer pill.
5. **Personal Assistants bridge**: Optionally surfaces interactive `personal-assistants` bot chats on Better Paseo's Tasks board.

## Install

Requires Paseo `>=0.20.0`. Zero runtime npm dependencies.

```bash
paseo plugin install github:shinelinxx/paseo-reply-guard
```

Update later:

```bash
paseo plugin update reply-guard
```
