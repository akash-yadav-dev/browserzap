/**
 * Side-panel features held back for internal testing before a public release.
 *
 * CHAT: the message box (typed messages to the agent) and the agent's replies
 * in the chat (the chat_reply tool). Off in the public 0.7.0; ON in the
 * internal 0.8 builds (owner, 2026-11-02). Chat is a Pro feature: before any
 * public release it must be off here or gated behind the licence in the bridge
 * (docs/RELEASE_CHECKLIST.md, "features held back"). The bridge offers
 * chat_reply only when BROWSERZAP_EXPERIMENTAL includes "chat" (tools.js).
 */
export const CHAT_ENABLED = true;
