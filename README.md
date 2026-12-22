# Doobie — the Bot 💘

Flirty, savage Discord bot by **Akshat Ojha**. Plays music, tells weather, talks with you, remembers your name, and plays games.

## Features
- 🎵 Music: `!play <song>`, `!skip`, `!pause`, `!resume`, `!stop`, `!queue`
- 🌦️ Weather: `!weather Delhi`
- 💬 Talk naturally: `hi doobie`, `doobie I love you`, `doobie who made you`
- 😏 Fun: `!flirt @user`, `!roast @user`, `!compliment @user`
- 🎮 Games: `!rps rock`, `!guess`, `!coinflip`, `!dice`, `!8ball <question>`
- 👋 Welcomes new members by name

## Setup (5 minutes)
1. Go to https://discord.com/developers/applications → **New Application** → name it **Doobie**
2. Left side **Bot** → **Add Bot** → **Reset Token** → copy token (keep secret!)
3. Same Bot page: turn ON **Message Content Intent** and **Server Members Intent**
4. Left side **OAuth2 → URL Generator**: tick `bot`, permissions: Send Messages, Embed Links, Connect, Speak, Read Message History. Copy URL, open it, add Doobie to your server.
5. On your computer: install Node.js 18+, then in this folder:
   ```
   npm install
   ```
6. Copy `.env.example` to `.env`, paste your token:
   ```
   DISCORD_TOKEN=your_token_here
   OWNER_NAME=Akshat
   ```
7. Start Doobie:
   ```
   npm start
   ```
8. In Discord type `!help` 🎉

## Keep Doobie online 24/7
Run on a free/cheap host (Railway, Render, a VPS, or your own PC). Set `DISCORD_TOKEN` as environment variable there. Never share your token or commit `.env` to GitHub.

## Portfolio
https://akshatbuilds14.github.io/akshat-website/
