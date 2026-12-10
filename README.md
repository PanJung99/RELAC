# RELAC

English | [简体中文](doc/README.zh-CN.md)

**R**elationship-driven **E**nglish **L**earning with **A**daptive AI **C**ompanions

RELAC takes its name from the initials highlighted above.

I want to build an English speaking practice app where you can have open-ended conversations with AI characters who have distinct personalities. They would help keep the conversation going and adapt their language to your level, making the conversation itself a reason to keep speaking.

> This project is in early development. A minimal backend is available; the features below describe what I hope to explore.

## Why I want to build this

I already have ways to improve my English listening skills, but speaking is still a struggle. Sometimes I know what I want to say but cannot put a sentence together. Sometimes I have to think in Chinese first and slowly translate. Even when I manage to say something, I am unsure whether it sounds natural or gets my meaning across.

I have used speaking apps such as Speak and Pingo, and have been thinking about what kind of practice works for me. Having an AI available to talk to does not necessarily make me want to keep talking. When I have little to say or little interest in the conversation partner, speaking practice still feels like a task I have to make myself do.

So I want to build something I find interesting enough to return to, giving me a more natural reason to speak.

## What I hope it will be like

I want to chat freely with AI characters who have distinct personalities, interests, opinions, and ways of speaking. They would share things, respond, joke, and bring up topics of their own. Eventually, there could be different characters to choose from, giving me people I want to get to know and keep talking to.

Conversations would be open-ended: something that happened today, a project, an interest, or a thought that just came to mind. Characters would pick up on what I say and ask follow-up questions to let the conversation develop naturally.

I see this as having elements of an AI companion app. When a character is engaging and the conversation is enjoyable, I have more motivation to express myself and come back another day. I hope to start having moments where I think, "I want to tell them about this."

## How it could help me practice speaking

Characters would help guide the conversation. When I do not know what to say, they could bring up a topic. When I can only manage a sentence or two, they could encourage me to add reasons, experiences, and details. When I get stuck, they could offer a little help so I can keep expressing myself.

The difficulty should be adjustable. The same character could adapt their vocabulary, sentence length, question complexity, and amount of assistance to my level, allowing me to participate while giving me opportunities to practice more complex expressions.

I want to start by making something I genuinely want to use, then see through regular use whether it helps me speak English more often and more willingly.

## Development

Requires Node.js 22.22+ and pnpm 10.

```sh
pnpm install
pnpm dev
```

The backend runs at `http://localhost:3000`. `GET /api/health` returns `{"status":"ok"}`.

Run `pnpm build` to build the backend, `pnpm start` to run the build, and `pnpm typecheck` to check types.
