require('dotenv').config();
process.on('unhandledRejection',e=>console.error('unhandled',e?.message||e));
process.on('uncaughtException',e=>console.error('uncaught',e?.message||e));
try{ process.env.FFMPEG_PATH=require('ffmpeg-static'); }catch(e){}
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, getVoiceConnection, generateDependencyReport, entersState, VoiceConnectionStatus, NoSubscriberBehavior } = require('@discordjs/voice');
console.log(generateDependencyReport());
const play = require('play-dl');
const crypto = require('crypto');
const { Readable } = require('stream');
// ACLClouds DNS is flaky (EAI_AGAIN) — retry network calls instead of failing the song.
async function fetchRetry(url, tries=3){ let lastErr; for(let i=0;i<tries;i++){ try{ return await fetch(url); }catch(e){ lastErr=e; console.error('fetch retry',i+1,e.code||e.message); await new Promise(r=>setTimeout(r,600*(i+1))); } } throw lastErr; }
let scReady=false;
async function ensureSoundCloud(){ if(scReady) return; const id=await play.getFreeClientID(); await play.setToken({soundcloud:{client_id:id}}); scReady=true; }
const decodeEntities=s=>String(s||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#0?39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>');
async function searchSaavn(q){ try{
  // search.getResults ranks far better than autocomplete (autocomplete gave a 1996
  // "Kesariya" instead of the Brahmastra one). Re-rank: full song, no remix/lofi/
  // teaser unless asked, title match, then popularity (play_count).
  const r=await fetchRetry('https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&p=1&n=10&q='+encodeURIComponent(q)).then(x=>x.json());
  const norm=s=>decodeEntities(s).toLowerCase().replace(/\(.*?\)/g,'').replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();
  const qn=norm(q), qWords=new Set(qn.split(' '));
  const badWords=['remix','lofi','instrumental','teaser','dance mix','mashup','cover','karaoke','sped up','slowed'];
  const scored=(r.results||[]).filter(s=>s.encrypted_media_url && Number(s.duration)>60).map(s=>{
    const t=decodeEntities(s.song), tn=norm(t);
    let score=Math.log10(Number(s.play_count)||1);
    if(tn===qn) score+=6; else if(qWords.size && [...qWords].every(w=>tn.includes(w))) score+=3;
    const artists=norm(s.primary_artists||'');
    if([...qWords].some(w=>w.length>2 && artists.includes(w))) score+=2;
    for(const b of badWords) if(t.toLowerCase().includes(b) && !q.toLowerCase().includes(b)) score-=8;
    return {s,score};
  }).sort((a,b)=>b.score-a.score);
  const top=scored[0]?.s;
  if(!top){ console.error('saavn: no playable result for',q); return null; }
  // DES-ECB via 3DES with the same key repeated (Node/OpenSSL 3 dropped plain DES,
  // but des-ede3 is available in Node 22 and 24). No extra library needed.
  const key=Buffer.concat([Buffer.from('38346591'),Buffer.from('38346591'),Buffer.from('38346591')]);
  const decipher=crypto.createDecipheriv('des-ede3',key,null);
  const url=Buffer.concat([decipher.update(Buffer.from(top.encrypted_media_url,'base64')),decipher.final()]).toString().replace(/_\d+\.mp4$/,'_160.mp4');
  return {title:decodeEntities(top.song)+' - '+decodeEntities(top.primary_artists||''),url,saavn:true,duration:Number(top.duration)||null};
 }catch(e){ console.error('saavn search failed:',e.code||e.message); return null; } }
async function searchSoundCloud(q){ await ensureSoundCloud(); let all=await play.search(q,{limit:10,source:{soundcloud:'tracks'}}); let r=all.filter(x=>(x.durationInSec||0)>60); if(!r.length){ const r2=await play.search(q.split(' ').slice(0,4).join(' '),{limit:10,source:{soundcloud:'tracks'}}); r=r2.filter(x=>(x.durationInSec||0)>60); if(!r.length) r=all.length?all:r2; } return r[0]?{title:r[0].name,url:r[0].permalink,candidates:r.map(x=>x.permalink)}:null; }
async function sourcesForQuery(q){
  const [sv, sc] = await Promise.allSettled([searchSaavn(q), searchSoundCloud(q)]);
  const sources = [];
  if (sv.status==='fulfilled' && sv.value) sources.push({type:'saavn', title:sv.value.title, url:sv.value.url, duration:sv.value.duration});
  if (sc.status==='fulfilled' && sc.value) sources.push({type:'soundcloud', title:sc.value.title, url:sc.value.url, candidates:sc.value.candidates});
  if (!sources.length) return null;
  return { title: sources[0].title, duration: sources[0].duration||null, sources };
}
async function resolveSong(input){
  const url=input.trim();
  if(/^https?:\/\//i.test(url)){
    if(url.includes('open.spotify.com')){
      let q=null;
      const id=url.match(/track\/([A-Za-z0-9]+)/)?.[1];
      if(id){ const html=await fetchRetry('https://open.spotify.com/embed/track/'+id).then(r=>r.text()).catch(()=> ''); const t=html.match(/<title[^>]*>([^<]+) \| Spotify<\/title>/)?.[1]; if(t) q=t.replace(' - ',' '); }
      if(!q){ const o=await fetchRetry('https://open.spotify.com/oembed?url='+encodeURIComponent(url)).then(r=>r.json()).catch(()=>null); q=o?.title; }
      if(!q) throw new Error('spotify not found');
      const found=await sourcesForQuery(q); if(found) return found;
      throw new Error('spotify not found');
    }
    if(url.includes('soundcloud.com')){ await ensureSoundCloud(); const info=await play.soundcloud(url);
      const byTitle=await searchSaavn(info.name).catch(()=>null);
      const sources=[]; if(byTitle) sources.push({type:'saavn',title:byTitle.title,url:byTitle.url,duration:byTitle.duration});
      sources.push({type:'soundcloud',title:info.name,url,candidates:[url]});
      return {title:info.name,duration:byTitle?.duration||null,sources}; }
    if(url.includes('youtube.com')||url.includes('youtu.be')){
      // YouTube blocks the hosting IP, so play the same song from JioSaavn/SoundCloud instead.
      let title=null;
      try{ const info=await play.video_basic_info(url); title=info.video_details.title; }
      catch(e){ const o=await fetchRetry('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(url)).then(r=>r.json()).catch(()=>null); title=o?.title; }
      if(title){ const found=await sourcesForQuery(title); if(found) return found; }
      throw new Error('youtube song not found elsewhere');
    }
    return {title:'Link',duration:null,sources:[{type:'direct',title:'Link',url}]};
  }
  return sourcesForQuery(url);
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
  if (!queues.has(guild.id)) {
    const q = { songs: [], player: createAudioPlayer({behaviors:{noSubscriber:NoSubscriberBehavior.Play}}), playing: false, current: null, guild, channel: null };
    q.player.on('error', e => { console.error('player error', e.message);
      const cur=q.current; if(!cur || cur.handled) return; cur.handled=true; q.current=null;
      if (!cur.intentional && cur.sourceIdx+1 < cur.song.sources.length) attemptSource(q, cur.song, cur.sourceIdx+1);
      else playNext(q.guild, q.channel); });
    q.player.on(AudioPlayerStatus.Idle, () => {
      const cur=q.current; if(!cur || cur.handled) return; cur.handled=true; q.current=null;
      const playedSec=(Date.now()-cur.startedAt)/1000;
      const endedEarly = !cur.intentional && playedSec < 20 && (!cur.song.duration || playedSec < cur.song.duration-15);
      console.log('idle after',Math.round(playedSec),'s source',cur.song.sources[cur.sourceIdx]?.type,'early',endedEarly);
      if (endedEarly && cur.sourceIdx+1 < cur.song.sources.length) { q.channel?.send('Ek source pe song ruk gaya, dusre player se try karta hu 🔁'); attemptSource(q, cur.song, cur.sourceIdx+1); }
      else playNext(q.guild, q.channel); });
    queues.set(guild.id, q);
  }
  return queues.get(guild.id);
}
async function streamForSource(src){
  if (src.type==='saavn' || src.type==='direct') {
    let url=src.url;
    for (let i=0;i<3;i++) { const r=await fetchRetry(url);
      if (r.ok && r.body) return {stream:Readable.fromWeb(r.body), type:'arbitrary'};
      console.error('stream http',r.status,url.split('/').pop());
      if (/_160\.mp4$/.test(url)) url=url.replace('_160.mp4','_96.mp4');
      else if (/_96\.mp4$/.test(url)) url=url.replace('_96.mp4','_48.mp4');
      else break; }
    throw new Error('stream not available');
  }
  let lastErr;
  for (const u of (src.candidates||[src.url])) { try{ await ensureSoundCloud(); return await play.stream(u); }catch(e){ lastErr=e; scReady=false; console.error('soundcloud stream failed',e.message); } }
  throw lastErr || new Error('soundcloud failed');
}
async function attemptSource(q, song, sourceIdx){
  const src=song.sources[sourceIdx];
  try {
    const stream=await streamForSource(src);
    const res=createAudioResource(stream.stream,{inputType:stream.type,inlineVolume:true}); res.volume?.setVolume(1);
    q.current={song,sourceIdx,startedAt:Date.now(),intentional:false,handled:false};
    q.player.play(res);
    if (sourceIdx===0) q.channel?.send(`🎶 Now playing **${song.title}** — requested by ${song.by}. Good taste, cutie 😏`);
    else q.channel?.send(`🎶 Ab chal raha hai **${song.title}** (${src.type==='saavn'?'JioSaavn':'SoundCloud'}) 🔥`);
  } catch(e) { console.error('attempt failed',src.type,e.message);
    if (sourceIdx+1 < song.sources.length) attemptSource(q, song, sourceIdx+1);
    else { q.channel?.send('That song refused to play har player pe. Dusra song try karo 😭'); playNext(q.guild, q.channel); } }
}
async function playNext(guild, channel) {
  const q = getQueue(guild); if (channel) q.channel=channel;
  const song = q.songs.shift();
  if (!song) { q.playing=false; q.current=null; return q.channel?.send('Queue finished. Someone play something, I get lonely 🥺'); }
  q.playing=true;
  attemptSource(q, song, 0);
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
      const song = { ...resolved, by: name };
      const q = getQueue(msg.guild); q.songs.push(song);
      let conn = getVoiceConnection(msg.guild.id);
      q.channel = msg.channel;
      if (!conn) { conn = joinVoiceChannel({ channelId: vc.id, guildId: msg.guild.id, adapterCreator: msg.guild.voiceAdapterCreator, selfDeaf:false, selfMute:false }); conn.subscribe(q.player); conn.on('error',e=>console.error('conn error',e)); }
      if (!q.playing) playNext(msg.guild, msg.channel); else msg.channel.send(`Added to queue: **${song.title}** 🎶`);
      return;
    }
    if (cmd === 'skip') { const q=getQueue(msg.guild); if(q.current) q.current.intentional=true; q.player.stop(); return msg.reply('Skipped. Next banger please 🔥'); }
    if (cmd === 'pause') { getQueue(msg.guild).player.pause(); return msg.reply('Paused ⏸️'); }
    if (cmd === 'resume') { getQueue(msg.guild).player.unpause(); return msg.reply('Resumed ▶️'); }
    if (cmd === 'stop' || cmd === 'disconnect' || cmd === 'leave') { const q = getQueue(msg.guild); q.songs = []; q.playing=false; if(q.current) q.current.intentional=true; q.current=null; q.player.stop(true); getVoiceConnection(msg.guild.id)?.destroy(); return msg.reply('Music stopped. I will miss your voice channel 🥺'); }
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
