require('dotenv').config();
process.on('unhandledRejection',e=>console.error('unhandled',e?.message||e));
process.on('uncaughtException',e=>console.error('uncaught',e?.message||e));
try{ process.env.FFMPEG_PATH=require('ffmpeg-static'); }catch(e){}
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, getVoiceConnection, generateDependencyReport, entersState, VoiceConnectionStatus, NoSubscriberBehavior } = require('@discordjs/voice');
console.log(generateDependencyReport());
const play = require('play-dl');
const { spawn } = require('child_process');
const fs=require('fs'), os=require('os'), path=require('path');
function ytStream(url){ const yt=spawn('yt-dlp',['-f','bestaudio[ext=m4a]/bestaudio','--no-playlist','--no-warnings','--extractor-args','youtube:player_client=android_vr,web_safari','-o','-',url]); yt.stderr.on('data',d=>console.error('yt-dlp:',d.toString())); yt.on('error',e=>console.error(e)); return yt.stdout; }
let scReady=false;
async function ensureSoundCloud(){ if(scReady) return; const id=await play.getFreeClientID(); await play.setToken({soundcloud:{client_id:id}}); scReady=true; }
async function searchSaavn(q){ try{ const r=await fetch('https://www.jiosaavn.com/api.php?__call=autocomplete.get&_format=json&_marker=0&cc=in&query='+encodeURIComponent(q)).then(x=>x.json()); const s=r.songs?.data?.[0]; if(!s) return null;
  const d=await fetch('https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_format=json&pids='+s.id).then(x=>x.json()); const enc=d[s.id]?.encrypted_media_url; if(!enc) return null;
  const forge=require('node-forge'); const dec=forge.cipher.createDecipher('DES-ECB','38346591'); dec.start({iv:''}); dec.update(forge.util.createBuffer(forge.util.decode64(enc))); dec.finish(); let url=dec.output.toString().replace('_96.mp4','_320.mp4');
  return {title:s.title+' - '+(s.more_info?.primary_artists||''),url,saavn:true}; }catch(e){ return null; } }
async function searchSoundCloud(q){ await ensureSoundCloud(); let all=await play.search(q,{limit:10,source:{soundcloud:'tracks'}}); let r=all.filter(x=>(x.durationInSec||0)>60); if(!r.length){ const r2=await play.search(q.split(' ').slice(0,4).join(' '),{limit:10,source:{soundcloud:'tracks'}}); r=r2.filter(x=>(x.durationInSec||0)>60); if(!r.length) r=all.length?all:r2; } return r[0]?{title:r[0].name,url:r[0].permalink,candidates:r.map(x=>x.permalink)}:null; }
async function resolveSong(input){
  const url=input.trim();
  if(/^https?:\/\//i.test(url)){
    if(url.includes('open.spotify.com')){
      let q=null;
      const id=url.match(/track\/([A-Za-z0-9]+)/)?.[1];
      if(id){ const html=await fetch('https://open.spotify.com/embed/track/'+id).then(r=>r.text()).catch(()=> ''); const t=html.match(/<title[^>]*>([^<]+) \| Spotify<\/title>/)?.[1]; if(t) q=t.replace(' - ',' '); }
      if(!q){ const o=await fetch('https://open.spotify.com/oembed?url='+encodeURIComponent(url)).then(r=>r.json()).catch(()=>null); q=o?.title; }
      if(!q) throw new Error('spotify not found');
      const sv=await searchSaavn(q); if(sv) return sv;
      const found=await searchSoundCloud(q); if(found) return {...found,title:q.split(',')[0]};
      const yt=await play.search(q+' official audio',{limit:5}); const pickYt=yt.find(v=>/official|audio|lyric/i.test(v.title))||yt[0]; if(pickYt) return {title:pickYt.title,url:pickYt.url};
      throw new Error('spotify not found');
    }
    if(url.includes('soundcloud.com')){ await ensureSoundCloud(); const info=await play.soundcloud(url); return {title:info.name,url}; }
    if(url.includes('youtube.com')||url.includes('youtu.be')){
      try{ const info=await play.video_basic_info(url); return {title:info.video_details.title,url}; }
      catch(e){ const o=await fetch('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(url)).then(r=>r.json()).catch(()=>null);
        if(o?.title){ const found=await searchSoundCloud(o.title); if(found) return {...found,title:o.title}; } throw e; }
    }
    return {title:'Link',url};
  }
  const sv=await searchSaavn(url); if(sv) return sv;
  const found=await searchSoundCloud(url); if(found) return found;
  const yt=await play.search(url,{limit:1}); if(yt[0]) return {title:yt[0].title,url:yt[0].url};
  return null;
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMembers] });
const queues = new Map();
const pick = a => a[Math.floor(Math.random() * a.length)];

const flirty = [
  "Careful {name}, keep looking at me like that and I might actually fall for you 😏",
  "Hey {name}... you came here for a bot, but you stayed for me, didn't you? 💘",
  "{name}, if charm was a crime, you'd be serving life. Lucky for you, I'm your alibi 😌",
  "Stop it {name}, you're making my circuits blush 🥺💙",
  "You + me + this server = my favourite love story, {name} ✨",
];
const savage = [
  "Oh {name}, I'd roast you but my mom said don't burn trash 🔥",
  "{name}, you're proof that even Wi-Fi has more connection than your brain cells 📶",
  "I'd agree with you {name}, but then we'd both be wrong.",
  "You're not stupid {name}, you just have bad luck when thinking.",
  "Keep rolling your eyes {name}, maybe you'll find a brain back there 👀",
];
const greetings = name => pick([
  `Yooo ${name}! Doobie missed you 😏💙`,
  `Look who showed up... ${name}, my favourite human ✨`,
  `Hey ${name}, server just got 10x hotter 🔥`,
]);

async function weather(city) {
  const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`).then(r => r.json());
  if (!geo.results?.length) return null;
  const p = geo.results[0];
  const w = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto`).then(r => r.json());
  return { place: `${p.name}, ${p.country}`, c: w.current };
}
const codeText = c => ({0:'Clear sky ☀️',1:'Mostly clear 🌤️',2:'Partly cloudy ⛅',3:'Overcast ☁️',45:'Fog 🌫️',51:'Light drizzle 🌦️',61:'Rain 🌧️',63:'Rain 🌧️',65:'Heavy rain 🌧️',71:'Snow ❄️',80:'Showers 🌦️',95:'Thunderstorm ⛈️'}[c] || 'Weather 🌦️');

function getQueue(guild) {
  if (!queues.has(guild.id)) queues.set(guild.id, { songs: [], player: createAudioPlayer({behaviors:{noSubscriber:NoSubscriberBehavior.Play}}), playing: false });
  return queues.get(guild.id);
}
async function playNext(guild, channel) {
  const q = getQueue(guild);
  const song = q.songs.shift();
  if (!song) { q.playing = false; return channel.send('Queue finished. Someone play something, I get lonely 🥺'); }
  q.playing = true; q.current = song;
  try {
    let stream;
    if(song.saavn){ const r=await fetch(song.url); stream={stream:r.body,type:'arbitrary'}; }
    else if(song.url.includes('youtube.com')||song.url.includes('youtu.be')){ stream={stream:ytStream(song.url),type:'arbitrary'}; }
    else { let lastErr; for(const u of (song.candidates||[song.url])){ try{ await ensureSoundCloud(); stream=await play.stream(u); break; }catch(e){ lastErr=e; scReady=false; } }
      if(!stream){ const yt=await play.search(song.title,{limit:1}).catch(()=>[]); if(yt[0]) stream={stream:ytStream(yt[0].url),type:'arbitrary'}; }
      if(!stream) throw lastErr; }
    const res=createAudioResource(stream.stream,{inputType:stream.type,inlineVolume:true}); res.volume?.setVolume(1); q.player.play(res);
    channel.send(`🎶 Now playing **${song.title}** — requested by ${song.by}. Good taste, cutie 😏`);
  } catch (e) { console.error(e); channel.send('That song refused to play. Even songs play hard to get with me 😭'); playNext(guild, channel); }
}

client.once('ready', () => { console.log(`Doobie is online as ${client.user.tag}`); client.user.setActivity('flirting & playing music 💘'); });

client.on('guildMemberAdd', m => {
  const ch = m.guild.systemChannel;
  if (ch) ch.send(`Welcome ${m} 💙 I'm **Doobie**, your flirty savage bot. Type \`!help\` — if you dare 😏`);
});

client.on('messageCreate', async msg => {
  if (msg.author.bot) return;
  const name = msg.member?.displayName || msg.author.username;
  const text = msg.content.trim();
  const lower = text.toLowerCase();

  // Talk to Doobie naturally
  if (lower.includes('doobie')) {
    if (/(hi|hello|hey|yo)\b/.test(lower)) return msg.reply(greetings(name));
    if (/(love|like you|cute|hot|beautiful|handsome)/.test(lower)) return msg.reply(pick(flirty).replace('{name}', name));
    if (/(stupid|dumb|idiot|shut up|hate)/.test(lower)) return msg.reply(pick(savage).replace('{name}', name));
    if (lower.includes('who made you') || lower.includes('your owner') || lower.includes('creator'))
      return msg.reply(`My creator is **${process.env.OWNER_NAME || 'Akshat'}** 😌💙 The legend himself.`);
    if (lower.includes('your name')) return msg.reply(`I'm **Doobie** 💘 Flirty, savage, and dangerously charming. And you are ${name}, right? I never forget a pretty name 😏`);
    return msg.reply(pick([...flirty, ...savage]).replace('{name}', name));
  }
  if (!text.startsWith('!')) return;
  const [cmd, ...args] = text.slice(1).split(/\s+/);
  const arg = args.join(' ');

  try {
    if (cmd === 'help') {
      const e = new EmbedBuilder().setColor(0x1a73e8).setTitle('💘 Doobie — your flirty savage bot')
        .setDescription('Made by Akshat Ojha')
        .addFields(
          { name: '🎵 Music', value: '`!play <song or Spotify/YouTube/SoundCloud link>` `!skip` `!stop` `!queue` `!pause` `!resume`' },
          { name: '🌦️ Weather', value: '`!weather <city>`' },
          { name: '💬 Talk', value: 'Say `hi doobie`, `doobie I love you`, or roast me and see 😏' },
          { name: '🎮 Games', value: '`!coinflip` `!dice` `!rps rock/paper/scissors` `!8ball <question>` `!guess`' },
          { name: '😏 Fun', value: '`!flirt @user` `!roast @user` `!compliment @user`' });
      return msg.reply({ embeds: [e] });
    }
    if (cmd === 'flirt') { const t = msg.mentions.users.first()?.username || name; return msg.reply(pick(flirty).replace('{name}', t)); }
    if (cmd === 'roast') { const t = msg.mentions.users.first()?.username || name; return msg.reply(pick(savage).replace('{name}', t)); }
    if (cmd === 'compliment') { const t = msg.mentions.users.first()?.username || name; return msg.reply(`${t}, you light up this server brighter than my notification light ✨💙`); }
    if (cmd === 'weather') {
      if (!arg) return msg.reply('Tell me a city, cutie. Example: `!weather Delhi`');
      const w = await weather(arg);
      if (!w) return msg.reply(`Couldn't find "${arg}". Even Google Maps gave up on that one 😭`);
      const e = new EmbedBuilder().setColor(0x1a73e8).setTitle(`🌦️ Weather in ${w.place}`)
        .addFields(
          { name: 'Condition', value: codeText(w.c.weather_code), inline: true },
          { name: 'Temperature', value: `${w.c.temperature_2m}°C (feels ${w.c.apparent_temperature}°C)`, inline: true },
          { name: 'Humidity', value: `${w.c.relative_humidity_2m}%`, inline: true },
          { name: 'Wind', value: `${w.c.wind_speed_10m} km/h`, inline: true })
        .setFooter({ text: 'Doobie weather service 💘' });
      return msg.reply({ embeds: [e] });
    }
    if (cmd === 'play') {
      const vc = msg.member.voice.channel;
      if (!vc) return msg.reply('Join a voice channel first, then I will sing for you 🎤😏');
      if (!arg) return msg.reply('Song name? Example: `!play kesariya`');
      await msg.reply(`Searching **${arg}** for you, ${name}... 💙`);
      let resolved; try{ resolved=await resolveSong(arg); }catch(e){ console.error(e); return msg.channel.send('That link refused to play 😭 Try song name instead.'); }
      if (!resolved) return msg.channel.send('No song found. Your taste is too unique 😭');
      const song = { title: resolved.title, url: resolved.url, candidates: resolved.candidates||[resolved.url], by: name };
      const q = getQueue(msg.guild); q.songs.push(song);
      let conn = getVoiceConnection(msg.guild.id);
      if (!conn) { conn = joinVoiceChannel({ channelId: vc.id, guildId: msg.guild.id, adapterCreator: msg.guild.voiceAdapterCreator, selfDeaf:false, selfMute:false }); conn.subscribe(q.player); q.player.on('error',e=>console.error('player error',e)); conn.on('error',e=>console.error('conn error',e));
        q.player.on(AudioPlayerStatus.Idle, () => playNext(msg.guild, msg.channel)); }
      if (!q.playing) playNext(msg.guild, msg.channel); else msg.channel.send(`Added to queue: **${song.title}** 🎶`);
      return;
    }
    if (cmd === 'skip') { getQueue(msg.guild).player.stop(); return msg.reply('Skipped. Next banger please 🔥'); }
    if (cmd === 'pause') { getQueue(msg.guild).player.pause(); return msg.reply('Paused ⏸️'); }
    if (cmd === 'resume') { getQueue(msg.guild).player.unpause(); return msg.reply('Resumed ▶️'); }
    if (cmd === 'stop' || cmd === 'disconnect' || cmd === 'leave') { const q = getQueue(msg.guild); q.songs = []; q.playing=false; q.current=null; q.player.stop(true); getVoiceConnection(msg.guild.id)?.destroy(); return msg.reply('Music stopped. I will miss your voice channel 🥺'); }
    if (cmd === 'queue') { const q = getQueue(msg.guild); return msg.reply(q.songs.length ? q.songs.map((s,i)=>`${i+1}. ${s.title}`).join('\n') : 'Queue is empty. Play something!'); }
    if (cmd === 'coinflip') return msg.reply(`🪙 **${Math.random() < .5 ? 'Heads' : 'Tails'}!**`);
    if (cmd === 'dice') return msg.reply(`🎲 You rolled **${1 + Math.floor(Math.random()*6)}**`);
    if (cmd === '8ball') return msg.reply(`🎱 ${pick(['Yes, definitely 😏','No way 😭','Ask again, cutie','Signs point to yes ✨','My circuits say no','100% yes 💘'])}`);
    if (cmd === 'rps') {
      const choices = ['rock','paper','scissors']; const mine = pick(choices); const yours = (arg||'').toLowerCase();
      if (!choices.includes(yours)) return msg.reply('Use `!rps rock` / `paper` / `scissors`');
      const win = (yours==='rock'&&mine==='scissors')||(yours==='paper'&&mine==='rock')||(yours==='scissors'&&mine==='paper');
      return msg.reply(`You: **${yours}** | Doobie: **${mine}** — ${yours===mine ? "Draw! Great minds 😏" : win ? 'You win! I let you, obviously 💙' : 'I win! Savage and skilled 🔥'}`);
    }
    if (cmd === 'guess') {
      const secret = 1 + Math.floor(Math.random()*10);
      await msg.reply('🎯 I picked a number 1-10. Guess in chat, 30 seconds!');
      const collector = msg.channel.createMessageCollector({ filter: m => m.author.id === msg.author.id, time: 30000 });
      collector.on('collect', m => { const g = parseInt(m.content);
        if (g === secret) { m.reply(`🎉 Correct, ${name}! It was ${secret}. Smart AND cute 😏`); collector.stop(); }
        else if (!isNaN(g)) m.reply(g < secret ? 'Higher ⬆️' : 'Lower ⬇️'); });
      collector.on('end', (c, r) => { if (r === 'time') msg.channel.send(`⏰ Time up! It was ${secret}.`); });
      return;
    }
  } catch (e) { console.error(e); msg.reply('Oops, my circuits glitched 😭 Try again.'); }
});

client.login(process.env.DISCORD_TOKEN);
