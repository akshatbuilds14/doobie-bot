require('dotenv').config();
process.on('unhandledRejection',e=>console.error('unhandled',e?.message||e));
process.on('uncaughtException',e=>console.error('uncaught',e?.message||e));
// prism-media finds ffmpeg itself (ffmpeg-static first, then system ffmpeg).
// Do NOT pass stream URLs to ffmpeg directly: the ffmpeg-static build segfaults
// on HTTPS input. Always pipe bytes via stdin.
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, getVoiceConnection, generateDependencyReport, entersState, VoiceConnectionStatus, NoSubscriberBehavior } = require('@discordjs/voice');
console.log(generateDependencyReport());
const play = require('play-dl');
const crypto = require('crypto');
const { Readable, PassThrough } = require('stream');
const { spawn } = require('child_process');
let FFMPEG='ffmpeg'; try{ FFMPEG=require('ffmpeg-static')||'ffmpeg'; }catch(e){}
// ACLClouds DNS is flaky (EAI_AGAIN) — retry network calls instead of failing the song.
async function fetchRetry(url, tries=3, opts){ let lastErr; for(let i=0;i<tries;i++){ try{ return await fetch(url, opts); }catch(e){ lastErr=e; console.error('fetch retry',i+1,e.code||e.message); await new Promise(r=>setTimeout(r,600*(i+1))); } } throw lastErr; }
let scReady=false, scClientId=null;
async function ensureSoundCloud(){ if(scReady) return scClientId; scClientId=await play.getFreeClientID(); await play.setToken({soundcloud:{client_id:scClientId}}); scReady=true; return scClientId; }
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
    const q = { songs: [], // The default maxMissedFrames is 5 (100ms): a tiny CPU pause on a small host
    // ends the song. Allow 30s; the 12s watchdog still handles real stalls.
    player: createAudioPlayer({behaviors:{noSubscriber:NoSubscriberBehavior.Play, maxMissedFrames:1500}}), playing: false, current: null, guild, channel: null };
    q.player.on('stateChange', (o,n)=>console.log('player', o.status, '->', n.status));
    q.player.on('error', e => { console.error('player error', e.message);
      const cur=q.current; if(!cur || cur.handled) return; cur.handled=true; clearInterval(cur.watchdog); clearInterval(cur.heartbeat); q.current=null;
      if (!cur.intentional && cur.sourceIdx+1 < cur.song.sources.length) attemptSource(q, cur.song, cur.sourceIdx+1);
      else playNext(q.guild, q.channel); });
    q.player.on(AudioPlayerStatus.Idle, () => {
      const cur=q.current; if(!cur || cur.handled) return; cur.handled=true; clearInterval(cur.watchdog); clearInterval(cur.heartbeat); q.current=null;
      // Position in the song = real audio sent, not wall-clock time.
      const position=cur.offset+cur.resource.playbackDuration/1000;
      const endedEarly = !cur.intentional && cur.song.duration && position < cur.song.duration-10;
      console.log('idle at',Math.round(position),'s /',cur.song.duration||'?','source',cur.song.sources[cur.sourceIdx]?.type,'early',!!endedEarly);
      // Resume from where it stopped: same source twice, then the next one.
      if (endedEarly && (cur.song.retries||0) < 3) {
        cur.song.retries=(cur.song.retries||0)+1;
        const next = cur.song.retries>2 && cur.sourceIdx+1<cur.song.sources.length ? cur.sourceIdx+1 : cur.sourceIdx;
        attemptSource(q, cur.song, next, position); }
      else playNext(q.guild, q.channel); });
    queues.set(guild.id, q);
  }
  return queues.get(guild.id);
}
const CDN_HEADERS = { 'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', 'Referer':'https://www.jiosaavn.com/' };
// Fetch a stream and prove bytes actually flow before handing it to the player.
// A CDN that accepts the connection but stalls (geo/IP throttling on the host)
// otherwise looks exactly like "Now playing" with silence forever.
// Download the whole file first, then hand ffmpeg a complete local buffer.
// Streaming straight from the CDN means one network hiccup on the weak host
// kills the song mid-play (the 30-40s stops). Songs are 3-8MB and the CDN
// serves them in seconds, so full download is fast and then playback cannot
// be interrupted by the network. Range-resume if a download drops midway.
async function downloadChecked(url, timeoutMs=30000){
  let parts=[], size=0, total=null, lastErr;
  for (let attempt=0; attempt<4; attempt++) {
    const ac=new AbortController();
    const timer=setTimeout(()=>ac.abort(), timeoutMs);
    try {
      const headers={...CDN_HEADERS};
      if (size) headers.Range='bytes='+size+'-';
      const r=await fetch(url,{headers, signal:ac.signal});
      if (!r.ok || !r.body) throw new Error('stream http '+r.status);
      if (size && r.status!==206) { parts=[]; size=0; } // server ignored Range, restart
      const cr=r.headers.get('content-range');
      if (cr) total=Number(cr.split('/')[1])||total;
      else if (r.headers.get('content-length')) total=size+Number(r.headers.get('content-length'));
      for await (const chunk of r.body) { parts.push(Buffer.from(chunk)); size+=chunk.length; }
      clearTimeout(timer);
      if (!total || size>=total) { console.log('downloaded',(size/1048576).toFixed(2),'MB from',new URL(url).host); return Buffer.concat(parts); }
      console.error('download short',size,'of',total,'resuming');
    } catch(e){ clearTimeout(timer); lastErr=e; console.error('download attempt',attempt+1,'failed at',size,'bytes:',e.code||e.message);
      await new Promise(r=>setTimeout(r,700*(attempt+1))); }
  }
  throw lastErr || new Error('download failed');
}
// Our own ffmpeg: cheapest Opus settings, and a big output buffer so encoding
// runs well ahead of playback. startSec resumes a song part-way through.
function transcode(parts, startSec=0){
  const args=['-loglevel','error','-i','pipe:0'];
  if (startSec>0) args.push('-ss',String(startSec));
  args.push('-vn','-ar','48000','-ac','2','-c:a','libopus','-b:a','96k','-compression_level','0','-frame_duration','20','-f','ogg','pipe:1');
  const ff=spawn(FFMPEG,args,{stdio:['pipe','pipe','pipe']});
  const out=new PassThrough({highWaterMark:8*1024*1024});
  let done=false;
  ff.stdin.on('error',()=>{}); // ffmpeg closed early; the exit log explains why
  ff.stderr.on('data',d=>console.error('ffmpeg:',String(d).trim().slice(0,300)));
  ff.on('error',e=>out.destroy(e));
  ff.on('exit',(code,signal)=>{ done=true; if(code||signal) console.log('ffmpeg exit code',code,'signal',signal); });
  out.once('close',()=>{ if(!done) ff.kill('SIGKILL'); });
  ff.stdout.pipe(out);
  Readable.from(parts).pipe(ff.stdin);
  return {stream:out, type:'ogg/opus'};
}
async function soundCloudStream(permalink){
  // play-dl's stream() 404s now: SoundCloud only offers HLS AAC transcodings.
  // Fetch the playlist ourselves and pipe init+media segments into ffmpeg.
  const cid=await ensureSoundCloud();
  const info=await play.soundcloud(permalink);
  const fmt=(info.formats||[]).find(f=>f.preset==='aac_160k') || (info.formats||[]).find(f=>f.preset==='aac_96k') || (info.formats||[])[0];
  if (!fmt) throw new Error('soundcloud no formats');
  const j=await fetchRetry(fmt.url+'?client_id='+cid).then(x=>x.json());
  if (!j.url) throw new Error('soundcloud no playlist url');
  const pl=await fetchRetry(j.url).then(x=>x.text());
  const lines=pl.split('\n').map(s=>s.trim()).filter(Boolean);
  const segUrls=[];
  const mapLine=lines.find(l=>l.startsWith('#EXT-X-MAP'));
  if (mapLine) { const m=mapLine.match(/URI="([^"]+)"/); if (m) segUrls.push(new URL(m[1], j.url).href); }
  for (const l of lines) if (!l.startsWith('#')) segUrls.push(new URL(l, j.url).href);
  if (!segUrls.length) throw new Error('soundcloud playlist empty');
  // Download every segment up front (with resume) so a mid-song network drop
  // on the host cannot kill playback, same as the Saavn path.
  const parts=[];
  for (const u of segUrls) parts.push(await downloadChecked(u));
  console.log('soundcloud downloaded',segUrls.length,'segments');
  return parts;
}
async function streamForSource(src, startSec=0){
  // src.data keeps the download so a resume starts instantly.
  if (src.data) return transcode(src.data, startSec);
  let lastErr;
  if (src.type==='saavn' || src.type==='direct') {
    let url=src.url;
    for (let i=0;i<3;i++) { try { src.data=[await downloadChecked(url)]; return transcode(src.data, startSec); }
      catch(e){ lastErr=e; console.error('stream failed', e.message, url.split('/').pop());
        if (/stalled|abort/i.test(e.message)) break; // same CDN will stall at any quality
        if (/_160\.mp4$/.test(url)) url=url.replace('_160.mp4','_96.mp4');
        else if (/_96\.mp4$/.test(url)) url=url.replace('_96.mp4','_48.mp4');
        else break; } }
    throw lastErr || new Error('stream not available');
  }
  for (const u of (src.candidates||[src.url])) { try{ src.data=await soundCloudStream(u); return transcode(src.data, startSec); }catch(e){ lastErr=e; scReady=false; console.error('soundcloud stream failed',e.message); } }
  throw lastErr || new Error('soundcloud failed');
}
async function attemptSource(q, song, sourceIdx, startSec=0){
  const src=song.sources[sourceIdx];
  try {
    console.log('attempt source', src.type, song.title);
    const stream=await streamForSource(src, startSec);
    const res=createAudioResource(stream.stream,{inputType:stream.type});
    const cur={song,sourceIdx,offset:startSec,intentional:false,handled:false,resource:res};
    q.current=cur;
    q.player.play(res);
    // Heartbeat: log playback progress every 15s so console screenshots show
    // exactly how far the song got and whether packets kept flowing.
    cur.heartbeat=setInterval(()=>{ if(cur.handled||q.current!==cur){clearInterval(cur.heartbeat);return;}
      const c=getVoiceConnection(q.guild.id);
      console.log('playing',Math.round(startSec+res.playbackDuration/1000),'s /',song.duration||'?','conn',c?c.state.status:'none'); },15000);
    // Watchdog: if no audio packets are dispatched, the source is stalled or the
    // transcoder died silently. Fall back instead of silent "Now playing" forever.
    let lastProgress=Date.now(), lastDuration=0;
    cur.watchdog=setInterval(()=>{
      if (cur.handled || q.current!==cur) { clearInterval(cur.watchdog); return; }
      if (q.player.state.status===AudioPlayerStatus.Paused) { lastProgress=Date.now(); return; }
      if (res.playbackDuration>lastDuration) { lastDuration=res.playbackDuration; lastProgress=Date.now(); return; }
      if (Date.now()-lastProgress>12000) {
        console.error('watchdog: no audio progress for 12s on', src.type, 'playbackDuration', res.playbackDuration);
        cur.handled=true; clearInterval(cur.watchdog); clearInterval(cur.heartbeat); q.current=null;
        try{ q.player.stop(true); }catch(e){}
        if (sourceIdx+1 < song.sources.length) { q.channel?.send('Ek source pe song ruk gaya, dusre player se try karta hu 🔁'); attemptSource(q, song, sourceIdx+1, startSec+res.playbackDuration/1000); }
        else { q.channel?.send('That song refused to play har player pe. Dusra song try karo 😭'); playNext(q.guild, q.channel); }
      }
    },3000);
    if (startSec>0) console.log('resumed at',Math.round(startSec),'s');
    else if (sourceIdx===0) q.channel?.send(`🎶 Now playing **${song.title}** — requested by ${song.by}. Good taste, cutie 😏`);
    else q.channel?.send(`🎶 Ab chal raha hai **${song.title}** (${src.type==='saavn'?'JioSaavn':'SoundCloud'}) 🔥`);
  } catch(e) { console.error('attempt failed',src.type,e.message);
    if (sourceIdx+1 < song.sources.length) attemptSource(q, song, sourceIdx+1, startSec);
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
      if (conn && (conn.state.status===VoiceConnectionStatus.Destroyed || conn.state.status===VoiceConnectionStatus.Disconnected)) { try{conn.destroy();}catch(e){} conn=null; }
      if (!conn) { conn = joinVoiceChannel({ channelId: vc.id, guildId: msg.guild.id, adapterCreator: msg.guild.voiceAdapterCreator, selfDeaf:false, selfMute:false }); conn.on('error',e=>console.error('conn error',e)); conn.on('stateChange',(o,n)=>console.log('conn',o.status,'->',n.status)); }
      if (conn.state.subscription?.player!==q.player) conn.subscribe(q.player);
      // Wait for the voice connection to actually be Ready before playing.
      // On the host the UDP handshake can stall in 'connecting' (seen in logs:
      // "conn not ready in 12s"); playing anyway burns the song into the void.
      // Rejoin fresh up to 3 times, waiting longer each time.
      for (let joinTry=0; joinTry<3 && conn.state.status!==VoiceConnectionStatus.Ready; joinTry++) {
        try { await entersState(conn, VoiceConnectionStatus.Ready, 15000); }
        catch(e){ console.error('conn not ready, state', conn.state.status, 'rejoining', joinTry+1);
          try{ conn.destroy(); }catch(err){}
          await new Promise(r=>setTimeout(r,1000));
          conn = joinVoiceChannel({ channelId: vc.id, guildId: msg.guild.id, adapterCreator: msg.guild.voiceAdapterCreator, selfDeaf:false, selfMute:false });
          conn.on('error',e=>console.error('conn error',e)); conn.on('stateChange',(o,n)=>console.log('conn',o.status,'->',n.status));
          conn.subscribe(q.player); }
      }
      if (conn.state.status!==VoiceConnectionStatus.Ready) {
        q.songs = q.songs.filter(s=>s!==song);
        return msg.channel.send('Voice channel se connect nahi ho pa raha 😭 Ek baar phir `!play` try karo, ya mujhe voice channel se disconnect karke dobara bulao.');
      }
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

if (require.main===module) client.login(process.env.DISCORD_TOKEN);
module.exports={ resolveSong, streamForSource, attemptSource, getQueue };
