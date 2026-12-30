import type { MetadataRoute } from 'next'

// Kevin 2026-12-29: keep AI crawlers out of the app. The big AI companies' crawlers honour this file;
// Vercel's firewall (Bot Management → AI bots) blocks the ones that don't. Search engines may still
// list the public pages, but not the staff app, guest pages or the API.
export const AI_CRAWLERS = [
  'GPTBot', 'ChatGPT-User', 'OAI-SearchBot', 'ClaudeBot', 'Claude-Web', 'Claude-User', 'Claude-SearchBot', 'anthropic-ai',
  'Google-Extended', 'GoogleOther', 'Applebot-Extended', 'PerplexityBot', 'Perplexity-User', 'CCBot', 'Bytespider',
  'Amazonbot', 'meta-externalagent', 'FacebookBot', 'cohere-ai', 'cohere-training-data-crawler', 'Diffbot',
  'ImagesiftBot', 'Omgilibot', 'Timpibot', 'YouBot', 'DuckAssistBot', 'MistralAI-User', 'PanguBot', 'AI2Bot',
]

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: AI_CRAWLERS, disallow: '/' },
      { userAgent: '*', allow: '/', disallow: ['/api/', '/*/staff', '/*/guest', '/*/widget'] },
    ],
  }
}
