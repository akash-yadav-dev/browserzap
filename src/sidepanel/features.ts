/**
 * Side-panel features held back for internal testing before a public release.
 *
 * CHAT: the message box (typed messages to the agent) and the agent's replies
 * in the chat (the chat_reply tool). Built and tested, released in 0.8 for
 * internal use with a listener; off in the public 0.7.0. The bridge offers
 * chat_reply only when BROWSERZAP_EXPERIMENTAL includes "chat" (tools.js).
 */
export const CHAT_ENABLED = false;
