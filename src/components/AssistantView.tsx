import React, { useState } from 'react';
import { Send, Sparkles, Trash2 } from 'lucide-react';
import { CURRENT_TERMS_VERSION, FeedPost, UserProfile } from '../types';

interface AssistantViewProps {
  meProfile: UserProfile;
  posts: FeedPost[];
  usersMap: Record<string, UserProfile>;
  mutualCount: number;
  onDraftPost?: (text: string) => void;
}

interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  ts: number;
}

const QUICK_PROMPTS = [
  'Summarize my timeline',
  'Draft a short post update',
  'How do Message Requests work?',
  'Check my Privacy & Terms status',
];

function buildAssistantReply(
  prompt: string,
  meProfile: UserProfile,
  posts: FeedPost[],
  usersMap: Record<string, UserProfile>,
  mutualCount: number
): string {
  const q = prompt.trim().toLowerCase();

  if (q.includes('summarize') || q.includes('timeline') || q.includes('feed')) {
    if (posts.length === 0) {
      return 'Your PulseChat timeline has no posts yet. Try publishing a text or image update from the Home composer.';
    }
    const recent = posts.slice(0, 5);
    const authorSet = new Set(recent.map((p) => usersMap[p.authorId]?.displayName || p.authorName || 'Member'));
    const imagePosts = recent.filter((p) => (p.images?.length || 0) > 0).length;
    const totalReactions = recent.reduce((acc, p) => acc + Object.keys(p.likes || {}).length, 0);
    const highlights = recent
      .filter((p) => (p.caption || '').trim().length > 0)
      .slice(0, 3)
      .map((p) => `• ${usersMap[p.authorId]?.displayName || p.authorName || 'Member'}: "${(p.caption || '').slice(0, 90)}"`)
      .join('\n');
    return [
      `Recent timeline snapshot (${recent.length} latest posts from ${authorSet.size} people · ${imagePosts} with photos · ${totalReactions} reactions):`,
      highlights || '• Recent posts are image-only updates.',
    ].join('\n');
  }

  if (q.includes('draft') || q.includes('write') || q.includes('post')) {
    const name = meProfile.displayName || 'everyone';
    return `Here are 3 quick PulseChat post ideas for ${name}:\n\n1. "Quick check-in: what's one thing you're excited to finish this week?"\n2. "Sharing a snapshot from today — keeping things simple and focused."\n3. "Anyone up for a quick audio catch-up in Calls later?"\n\nCopy one into the Post composer on Home and attach up to 4 images if you'd like.`;
  }

  if (q.includes('request') || q.includes('message') || q.includes('dm') || q.includes('inbox') || q.includes('call')) {
    return [
      `You currently have ${mutualCount} mutual connection${mutualCount === 1 ? '' : 's'}.`,
      '• Message Requests: DMs from non-mutual users stay in the Requests filter inside Chat.',
      '• Automatic Migration: As soon as both users accept a follow-back, the thread moves straight into your primary Chat inbox.',
      '• Audio Calls & Active Status: Unlocked automatically for mutual accepted follows (using WebRTC with STUN/TURN fallback).',
    ].join('\n');
  }

  if (q.includes('privacy') || q.includes('term') || q.includes('verify') || q.includes('badge')) {
    return [
      `Terms & Privacy version on file: ${meProfile.termsAcceptedVersion || CURRENT_TERMS_VERSION}.`,
      `Active Status visibility: ${(meProfile.activeStatusEnabled ?? meProfile.activeStatusVisible) !== false ? 'On (mutual friends only)' : 'Hidden'}.`,
      '• Verified badges are strictly owner-approved via Settings → Premium (never self-assigned).',
      '• You can export your account archive or submit a deactivation request anytime in Settings → Your account.',
    ].join('\n');
  }

  return `I'm your PulseChat Assistant. Right now you have ${posts.length} visible timeline post${posts.length === 1 ? '' : 's'} and ${mutualCount} mutual connection${mutualCount === 1 ? '' : 's'}.\n\nAsk me to summarize your timeline, draft a post, explain Message Requests and Calls, or review your Privacy & Terms status.`;
}

export const AssistantView: React.FC<AssistantViewProps> = ({
  meProfile,
  posts,
  usersMap,
  mutualCount,
}) => {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<AssistantMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: `Hi ${meProfile.displayName || 'there'} — I'm the PulseChat Assistant. I can summarize your timeline, help draft a post, or explain messaging, calls, and privacy controls.`,
      ts: Date.now(),
    },
  ]);

  const sendPrompt = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const now = Date.now();
    const userMsg: AssistantMessage = {
      id: `u_${now}`,
      role: 'user',
      text: clean,
      ts: now,
    };
    const replyMsg: AssistantMessage = {
      id: `a_${now + 1}`,
      role: 'assistant',
      text: buildAssistantReply(clean, meProfile, posts, usersMap, mutualCount),
      ts: now + 1,
    };
    setMessages((prev) => [...prev, userMsg, replyMsg]);
    setInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendPrompt(input);
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-4rem)] lg:h-screen">
      <div className="px-4 py-3 border-b border-[var(--pc-border)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0] flex items-center justify-center">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-lg font-extrabold leading-tight">Assistant</h2>
            <p className="text-xs text-[var(--pc-muted)]">PulseChat helper · Private to your device</p>
          </div>
        </div>
        {messages.length > 1 && (
          <button
            type="button"
            onClick={() =>
              setMessages([
                {
                  id: 'welcome_reset',
                  role: 'assistant',
                  text: 'Conversation cleared. How can I help with PulseChat today?',
                  ts: Date.now(),
                },
              ])
            }
            className="p-2 rounded-full text-[var(--pc-muted)] hover:bg-[var(--pc-hover)] hover:text-[var(--pc-text)]"
            aria-label="Clear conversation"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto pc-scroll p-4 space-y-4">
        <div className="flex flex-wrap gap-2">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => sendPrompt(prompt)}
              className="px-3.5 py-2 rounded-full border border-[var(--pc-border)] bg-[var(--pc-surface)] hover:bg-[var(--pc-hover)] text-xs font-semibold transition-colors"
            >
              {prompt}
            </button>
          ))}
        </div>

        <div className="space-y-3">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm whitespace-pre-line leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-[#1d9bf0] text-white'
                    : 'bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[var(--pc-text)]'
                }`}
              >
                {m.text}
              </div>
            </div>
          ))}
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="p-3 border-t border-[var(--pc-border)] flex items-center gap-2 bg-[var(--pc-bg)]"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Assistant about your timeline, drafts, or settings..."
          className="flex-1 h-11 px-4 rounded-full bg-[var(--pc-surface-2)] text-sm outline-none focus:ring-2 focus:ring-[#1d9bf0]"
        />
        <button
          type="submit"
          disabled={!input.trim()}
          aria-label="Send prompt"
          className="w-11 h-11 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white flex items-center justify-center shrink-0 disabled:opacity-40"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
