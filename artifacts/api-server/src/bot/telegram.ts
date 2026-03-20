import { Telegraf, Context } from "telegraf";
import { message } from "telegraf/filters";
import { ai } from "@workspace/integrations-gemini-ai";
import axios from "axios";
import { logger } from "../lib/logger.js";
import * as ytdl from "@distube/ytdl-core";
import YoutubeSearchApi from "youtube-search-api";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!BOT_TOKEN) {
  throw new Error("TELEGRAM_BOT_TOKEN must be set.");
}

export const bot = new Telegraf(BOT_TOKEN);

const WELCOME_MESSAGE = `<b>🤖 Pro Master AI Bot</b>ga xush kelibsiz!

Men quyidagilarni qila olaman:

📸 <b>Rasm tahlili</b> — Rasm yuboring, undagi hamma narsani tahlil qilaman

💬 <b>Pro AI Suhbat</b> — Har qanday savolingizga professional javob beraman

🎵 <b>Shazam</b> — Ovoz xabari yuboring, qo'shiqni aniqlab MP3 yuboraman

🎬 <b>Video yuklab olish</b> — YouTube/Instagram linkini yuboring

🔍 <b>Qo'shiq izlash</b> — /song [nom] buyrug'i bilan MP3 yuklab oling

Boshlash uchun menga xabar yozing yoki rasm yuboring! 🚀`;

const HELP_MESSAGE = `📋 <b>Buyruqlar ro'yxati:</b>

/start — Botni ishga tushirish
/help — Yordam
/song [nom] — Qo'shiq izlash va MP3 yuklab olish

<b>Qo'shimcha imkoniyatlar:</b>
• 📸 Rasm yuboring → AI tahlil qiladi
• 🎤 Ovoz yuboring → Shazam aniqlaydi
• 🎬 YouTube/Instagram link → Video/audio yuklab oladi
• 💬 Matn yozing → AI javob beradi`;

function markdownToHtml(text: string): string {
  let result = text;
  result = result.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  result = result.replace(/```[\w]*\n?([\s\S]*?)```/g, "<pre>$1</pre>");
  result = result.replace(/`([^`]+)`/g, "<code>$1</code>");
  result = result.replace(/\*\*\*([^*]+)\*\*\*/g, "<b><i>$1</i></b>");
  result = result.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  result = result.replace(/\*([^*\n]+)\*/g, "<i>$1</i>");
  result = result.replace(/^#{1,3}\s+(.+)$/gm, "<b>$1</b>");
  return result;
}

async function safeSendHtml(ctx: Context, text: string): Promise<void> {
  const MAX_LEN = 4000;
  const chunks = [];
  for (let i = 0; i < text.length; i += MAX_LEN) {
    chunks.push(text.slice(i, i + MAX_LEN));
  }
  for (const chunk of chunks) {
    try {
      await ctx.reply(chunk, { parse_mode: "HTML" });
    } catch {
      await ctx.reply(chunk.replace(/<[^>]*>/g, ""));
    }
  }
}

async function downloadTelegramFile(fileId: string): Promise<Buffer> {
  const fileLink = await bot.telegram.getFileLink(fileId);
  const response = await axios.get(fileLink.href, {
    responseType: "arraybuffer",
    timeout: 30000,
  });
  return Buffer.from(response.data);
}

function extractYouTubeId(url: string): string | null {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/,
    /youtube\.com\/shorts\/([^&\n?#]+)/,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function extractInstagramShortcode(url: string): string | null {
  const match = url.match(/instagram\.com\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

function detectUrl(text: string): { type: "youtube" | "instagram" | null; url: string | null } {
  const urlMatch = text.match(/https?:\/\/[^\s]+/);
  if (!urlMatch) return { type: null, url: null };
  const url = urlMatch[0];
  if (url.includes("youtube.com") || url.includes("youtu.be")) {
    return { type: "youtube", url };
  }
  if (url.includes("instagram.com")) {
    return { type: "instagram", url };
  }
  return { type: null, url };
}

async function getInstagramVideoUrl(shortcode: string): Promise<string | null> {
  try {
    const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/`;
    const response = await axios.get(embedUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 Chrome/95.0.4638.50 Mobile Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      timeout: 15000,
    });
    const html = response.data as string;
    const videoMatch = html.match(/video_url\\?":\s*\\?"([^"\\]+)"/);
    if (videoMatch) {
      return decodeURIComponent(videoMatch[1].replace(/\\u0026/g, "&").replace(/\\/g, ""));
    }
    const srcMatch = html.match(/<video[^>]+src=["']([^"']+)["']/);
    if (srcMatch) return srcMatch[1];
    return null;
  } catch (err) {
    logger.warn({ err }, "Failed to get Instagram video URL");
    return null;
  }
}

async function downloadYouTubeAudio(
  videoUrl: string
): Promise<{ buffer: Buffer; title: string; author: string } | null> {
  try {
    const info = await ytdl.getInfo(videoUrl);
    const audioFormat = ytdl.chooseFormat(info.formats, {
      quality: "highestaudio",
      filter: "audioonly",
    });
    if (!audioFormat?.url) return null;
    const response = await axios.get(audioFormat.url, {
      responseType: "arraybuffer",
      timeout: 90000,
      maxContentLength: 50 * 1024 * 1024,
    });
    return {
      buffer: Buffer.from(response.data),
      title: info.videoDetails.title,
      author: info.videoDetails.author.name,
    };
  } catch (err) {
    logger.warn({ err }, "Failed to download YouTube audio");
    return null;
  }
}

async function downloadYouTubeVideo(
  videoUrl: string
): Promise<{ buffer: Buffer; title: string } | null> {
  try {
    const info = await ytdl.getInfo(videoUrl);
    const format = ytdl.chooseFormat(info.formats, {
      quality: "18",
    });
    if (!format?.url) return null;
    const response = await axios.get(format.url, {
      responseType: "arraybuffer",
      timeout: 90000,
      maxContentLength: 50 * 1024 * 1024,
    });
    return {
      buffer: Buffer.from(response.data),
      title: info.videoDetails.title,
    };
  } catch (err) {
    logger.warn({ err }, "Failed to download YouTube video");
    return null;
  }
}

async function identifyAudioWithGemini(
  audioBuffer: Buffer,
  mimeType: string
): Promise<{ title: string; artist: string } | null> {
  try {
    const validMime = ["audio/ogg", "audio/mpeg", "audio/mp4", "audio/wav", "audio/webm"].includes(mimeType)
      ? mimeType
      : "audio/mpeg";
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: validMime as "audio/ogg" | "audio/mpeg" | "audio/mp4",
                data: audioBuffer.toString("base64"),
              },
            },
            {
              text: `Ushbu audio faylni tinglang va FAQAT JSON ko'rinishida javob bering:\n{"title": "qo'shiq nomi", "artist": "artist nomi"}\n\nAniqlab bo'lmasangiz: {"title": null, "artist": null}`,
            },
          ],
        },
      ],
      config: { maxOutputTokens: 256 },
    });
    const text = response.text?.trim();
    if (!text) return null;
    const jsonMatch = text.match(/\{[^}]+\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    if (parsed.title && parsed.artist) return { title: parsed.title, artist: parsed.artist };
    return null;
  } catch (err) {
    logger.warn({ err }, "Gemini audio identification failed");
    return null;
  }
}

async function analyzeImageWithGemini(
  imageBuffer: Buffer,
  mimeType: string,
  userQuestion?: string
): Promise<string> {
  const prompt = userQuestion
    ? `Foydalanuvchi savolni berdi: "${userQuestion}"\n\nRasmni diqqat bilan ko'rib, savolga to'liq javob bering. O'zbekcha javob bering.`
    : `Bu rasmni professional tarzda tahlil qiling:\n1. Rasmda nima ko'rinyapti?\n2. Muhim detallar\n3. Rang va kompozitsiya\n4. Qiziqarli tomonlar\n\nO'zbekcha javob bering.`;

  const safeMime = (
    ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mimeType) ? mimeType : "image/jpeg"
  ) as "image/jpeg" | "image/png" | "image/webp" | "image/gif";

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: safeMime, data: imageBuffer.toString("base64") } },
          { text: prompt },
        ],
      },
    ],
    config: { maxOutputTokens: 8192 },
  });
  return response.text ?? "Rasmni tahlil qilishda xatolik yuz berdi.";
}

async function chatWithGemini(
  userMessage: string,
  history: Array<{ role: string; text: string }>
): Promise<string> {
  const systemPrompt = `Sen "Pro Master AI" professional yordamchi botsan. O'zbek tilida muloqot qil (boshqa tilda yozsalar o'sha tilda javob ber). Har qanday savolga chuqur, foydali va to'liq javob ber. Emoji ishlat.`;

  const contents = [
    { role: "user" as const, parts: [{ text: systemPrompt }] },
    { role: "model" as const, parts: [{ text: "Tushundim! Men Pro Master AI yordamchiman." }] },
    ...history.map((h) => ({
      role: (h.role === "assistant" ? "model" : "user") as "user" | "model",
      parts: [{ text: h.text }],
    })),
    { role: "user" as const, parts: [{ text: userMessage }] },
  ];

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents,
    config: { maxOutputTokens: 8192 },
  });
  return response.text ?? "Javob yaratishda xatolik yuz berdi.";
}

async function downloadAndSendMP3(
  ctx: Context,
  songTitle: string,
  artist: string
): Promise<void> {
  const statusMsg = await ctx.reply(
    `⏬ <b>${artist} - ${songTitle}</b> yuklanmoqda...`,
    { parse_mode: "HTML" }
  );
  try {
    const query = `${artist} ${songTitle} official audio`;
    const results = await YoutubeSearchApi.GetListByKeyword(query, false, 5);
    if (!results?.items?.length) {
      await ctx.telegram.editMessageText(
        ctx.chat!.id,
        (statusMsg as { message_id: number }).message_id,
        undefined,
        "❌ Qo'shiq topilmadi."
      );
      return;
    }
    const video = results.items[0];
    const videoUrl = `https://www.youtube.com/watch?v=${video.id}`;
    const audio = await downloadYouTubeAudio(videoUrl);
    if (!audio) {
      await ctx.telegram.editMessageText(
        ctx.chat!.id,
        (statusMsg as { message_id: number }).message_id,
        undefined,
        "❌ Audiofaylni yuklab bo'lmadi."
      );
      return;
    }
    await ctx.telegram.deleteMessage(ctx.chat!.id, (statusMsg as { message_id: number }).message_id);
    const fileName = `${artist} - ${songTitle}.mp3`.replace(/[<>:"/\\|?*]/g, "");
    await ctx.replyWithAudio(
      { source: audio.buffer, filename: fileName },
      {
        title: songTitle,
        performer: artist,
        caption: `🎵 <b>${songTitle}</b>\n👤 <b>${artist}</b>\n\n✅ Pro Master AI tomonidan yuborildi`,
        parse_mode: "HTML",
      }
    );
  } catch (err) {
    logger.error({ err }, "Error sending MP3");
    await ctx.reply("❌ MP3 yuborishda xatolik yuz berdi. Qaytadan urinib ko'ring.");
  }
}

const userChatHistory = new Map<number, Array<{ role: string; text: string }>>();

bot.start((ctx) => {
  const name = ctx.from.first_name ?? "Foydalanuvchi";
  ctx.reply(`👋 Salom, <b>${name}</b>!\n\n${WELCOME_MESSAGE}`, { parse_mode: "HTML" });
});

bot.help((ctx) => {
  ctx.reply(HELP_MESSAGE, { parse_mode: "HTML" });
});

bot.command("song", async (ctx) => {
  const query = ctx.message.text.replace("/song", "").trim();
  if (!query) {
    await ctx.reply(
      "🎵 Qo'shiq nomini kiriting:\n\n/song Dilnoza Yusupova Yo'llar\n/song Michael Jackson Thriller"
    );
    return;
  }

  const statusMsg = await ctx.reply(`🔍 <b>"${query}"</b> qidirilmoqda...`, { parse_mode: "HTML" });

  try {
    const results = await YoutubeSearchApi.GetListByKeyword(`${query} audio`, false, 5);
    if (!results?.items?.length) {
      await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, undefined, "❌ Topilmadi.");
      return;
    }
    const video = results.items[0];
    const videoUrl = `https://www.youtube.com/watch?v=${video.id}`;
    const videoTitle = video.title ?? query;

    await ctx.telegram.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      undefined,
      `⏬ <b>${videoTitle}</b> yuklanmoqda...`,
      { parse_mode: "HTML" }
    );

    const audio = await downloadYouTubeAudio(videoUrl);
    if (!audio) {
      await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, undefined, "❌ Yuklab bo'lmadi.");
      return;
    }

    await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
    const fileName = `${videoTitle}.mp3`.replace(/[<>:"/\\|?*]/g, "");
    await ctx.replyWithAudio(
      { source: audio.buffer, filename: fileName },
      {
        title: videoTitle,
        caption: `🎵 <b>${videoTitle}</b>\n\n✅ Pro Master AI tomonidan yuborildi`,
        parse_mode: "HTML",
      }
    );
  } catch (err) {
    logger.error({ err }, "Error in /song command");
    await ctx.reply("❌ Xatolik yuz berdi. Qaytadan urinib ko'ring.");
  }
});

bot.on(message("photo"), async (ctx) => {
  await ctx.sendChatAction("upload_photo");
  try {
    const photos = ctx.message.photo;
    const photo = photos[photos.length - 1];
    const caption = ctx.message.caption;
    const statusMsg = await ctx.reply("🔍 Rasm tahlil qilinmoqda...");
    const fileBuffer = await downloadTelegramFile(photo.file_id);
    const analysis = await analyzeImageWithGemini(fileBuffer, "image/jpeg", caption);
    await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
    const htmlText = `🖼️ <b>Rasm tahlili:</b>\n\n${markdownToHtml(analysis)}`;
    await safeSendHtml(ctx, htmlText);
  } catch (err) {
    logger.error({ err }, "Error analyzing photo");
    await ctx.reply("❌ Rasmni tahlil qilishda xatolik yuz berdi.");
  }
});

bot.on(message("voice"), async (ctx) => {
  const statusMsg = await ctx.reply("🎵 Ovoz tahlil qilinmoqda...");
  try {
    const voice = ctx.message.voice;
    if (voice.duration > 60) {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "⚠️ Ovoz xabari juda uzun. 60 soniyadan qisqa yuboring."
      );
      return;
    }
    const audioBuffer = await downloadTelegramFile(voice.file_id);
    await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, undefined, "🎵 Qo'shiq aniqlanmoqda...");
    const songInfo = await identifyAudioWithGemini(audioBuffer, "audio/ogg");
    if (songInfo) {
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
      await ctx.reply(
        `🎵 <b>Qo'shiq aniqlandi!</b>\n\n🎤 <b>Artist:</b> ${songInfo.artist}\n📀 <b>Nomi:</b> ${songInfo.title}\n\n⏬ MP3 yuklanmoqda...`,
        { parse_mode: "HTML" }
      );
      await downloadAndSendMP3(ctx, songInfo.title, songInfo.artist);
    } else {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "🤔 Qo'shiq aniqlanmadi.\n\n/song buyrug'i bilan qo'shiqni izlang:\n/song [artist nomi] [qo'shiq nomi]"
      );
    }
  } catch (err) {
    logger.error({ err }, "Error processing voice message");
    await ctx.reply("❌ Ovoz xabarini qayta ishlashda xatolik yuz berdi.");
  }
});

bot.on(message("audio"), async (ctx) => {
  const audio = ctx.message.audio;
  if (audio.title || audio.performer) {
    await downloadAndSendMP3(ctx, audio.title ?? "Audio", audio.performer ?? "");
    return;
  }
  const statusMsg = await ctx.reply("🎵 Qo'shiq aniqlanmoqda...");
  try {
    const audioBuffer = await downloadTelegramFile(audio.file_id);
    const songInfo = await identifyAudioWithGemini(audioBuffer, audio.mime_type ?? "audio/mpeg");
    if (songInfo) {
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
      await ctx.reply(
        `🎵 <b>Qo'shiq aniqlandi!</b>\n\n🎤 <b>Artist:</b> ${songInfo.artist}\n📀 <b>Nomi:</b> ${songInfo.title}`,
        { parse_mode: "HTML" }
      );
      await downloadAndSendMP3(ctx, songInfo.title, songInfo.artist);
    } else {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "🤔 Qo'shiq aniqlanmadi. /song buyrug'i bilan qidiring."
      );
    }
  } catch (err) {
    logger.error({ err }, "Error processing audio");
    await ctx.reply("❌ Audioni qayta ishlashda xatolik yuz berdi.");
  }
});

bot.on(message("document"), async (ctx) => {
  const doc = ctx.message.document;
  const mime = doc.mime_type ?? "";
  if (mime.startsWith("image/")) {
    const statusMsg = await ctx.reply("🔍 Rasm tahlil qilinmoqda...");
    try {
      const fileBuffer = await downloadTelegramFile(doc.file_id);
      const analysis = await analyzeImageWithGemini(fileBuffer, mime);
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
      await safeSendHtml(ctx, `🖼️ <b>Rasm tahlili:</b>\n\n${markdownToHtml(analysis)}`);
    } catch (err) {
      logger.error({ err }, "Error analyzing document image");
      await ctx.reply("❌ Rasmni tahlil qilishda xatolik yuz berdi.");
    }
  } else {
    await ctx.reply("📁 Rasm yooki audio fayl yuboring.");
  }
});

bot.on(message("text"), async (ctx) => {
  const userText = ctx.message.text;
  const userId = ctx.from.id;
  if (userText.startsWith("/")) return;

  const { type: urlType, url } = detectUrl(userText);

  if (urlType === "youtube" && url) {
    const videoId = extractYouTubeId(url);
    if (!videoId) {
      await ctx.reply("❌ YouTube link noto'g'ri.");
      return;
    }

    const statusMsg = await ctx.reply("⏳ YouTube video tahlil qilinmoqda...");

    try {
      const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const info = await ytdl.getInfo(videoUrl);
      const title = info.videoDetails.title;
      const author = info.videoDetails.author.name;
      const duration = Math.floor(Number(info.videoDetails.lengthSeconds) / 60);

      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        `🎬 <b>${title}</b>\n👤 ${author}\n⏱ ${duration} daqiqa\n\nNimani yuklamoqchisiz?`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "🎵 MP3 Audio", callback_data: `yt_audio:${videoId}` },
                { text: "🎬 Video (360p)", callback_data: `yt_video:${videoId}` },
              ],
              [{ text: "🎤 Qo'shiqni aniqlash", callback_data: `yt_shazam:${videoId}` }],
            ],
          },
        }
      );
    } catch (err) {
      logger.error({ err }, "YouTube info error");
      await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, undefined, "❌ YouTube linkni yuklashda xatolik.");
    }
    return;
  }

  if (urlType === "instagram" && url) {
    const shortcode = extractInstagramShortcode(url);
    if (!shortcode) {
      await ctx.reply("❌ Instagram link noto'g'ri.");
      return;
    }

    const statusMsg = await ctx.reply("⏳ Instagram video yuklanmoqda...");

    try {
      const videoUrl = await getInstagramVideoUrl(shortcode);
      if (!videoUrl) {
        await ctx.telegram.editMessageText(
          ctx.chat.id,
          statusMsg.message_id,
          undefined,
          "❌ Instagram videoni yuklab bo'lmadi. Post ochiq (public) bo'lishi kerak."
        );
        return;
      }

      await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, undefined, "⏬ Video yuklanmoqda...");

      const response = await axios.get(videoUrl, {
        responseType: "arraybuffer",
        timeout: 60000,
        maxContentLength: 50 * 1024 * 1024,
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36",
        },
      });

      const videoBuffer = Buffer.from(response.data);
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);

      await ctx.replyWithVideo(
        { source: videoBuffer, filename: "instagram_video.mp4" },
        {
          caption: `🎬 <b>Instagram Video</b>\n\n✅ Pro Master AI tomonidan yuborildi`,
          parse_mode: "HTML",
        }
      );
    } catch (err) {
      logger.error({ err }, "Instagram download error");
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "❌ Instagram videoni yuklab bo'lmadi. Post public bo'lishi kerak."
      );
    }
    return;
  }

  await ctx.sendChatAction("typing");
  if (!userChatHistory.has(userId)) userChatHistory.set(userId, []);
  const history = userChatHistory.get(userId)!;

  try {
    const response = await chatWithGemini(userText, history);
    history.push({ role: "user", text: userText });
    history.push({ role: "assistant", text: response });
    if (history.length > 20) history.splice(0, 2);
    await safeSendHtml(ctx, markdownToHtml(response));
  } catch (err) {
    logger.error({ err }, "Error generating AI response");
    await ctx.reply("❌ Javob yaratishda xatolik yuz berdi. Qaytadan urinib ko'ring.");
  }
});

bot.action(/^yt_audio:(.+)$/, async (ctx) => {
  const videoId = ctx.match[1];
  await ctx.answerCbQuery("⏬ Audio yuklanmoqda...");
  await ctx.editMessageReplyMarkup(undefined);

  const statusMsg = await ctx.reply("🎵 Audio yuklanmoqda...");
  try {
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const audio = await downloadYouTubeAudio(videoUrl);
    if (!audio) {
      await ctx.telegram.editMessageText(ctx.chat!.id, (statusMsg as { message_id: number }).message_id, undefined, "❌ Audio yuklab bo'lmadi.");
      return;
    }
    await ctx.telegram.deleteMessage(ctx.chat!.id, (statusMsg as { message_id: number }).message_id);
    const fileName = `${audio.title}.mp3`.replace(/[<>:"/\\|?*]/g, "");
    await ctx.replyWithAudio(
      { source: audio.buffer, filename: fileName },
      {
        title: audio.title,
        performer: audio.author,
        caption: `🎵 <b>${audio.title}</b>\n👤 ${audio.author}\n\n✅ Pro Master AI`,
        parse_mode: "HTML",
      }
    );
  } catch (err) {
    logger.error({ err }, "yt_audio error");
    await ctx.reply("❌ Audio yuklab bo'lmadi.");
  }
});

bot.action(/^yt_video:(.+)$/, async (ctx) => {
  const videoId = ctx.match[1];
  await ctx.answerCbQuery("⏬ Video yuklanmoqda...");
  await ctx.editMessageReplyMarkup(undefined);

  const statusMsg = await ctx.reply("🎬 Video yuklanmoqda...");
  try {
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const video = await downloadYouTubeVideo(videoUrl);
    if (!video) {
      await ctx.telegram.editMessageText(ctx.chat!.id, (statusMsg as { message_id: number }).message_id, undefined, "❌ Video yuklab bo'lmadi.");
      return;
    }
    await ctx.telegram.deleteMessage(ctx.chat!.id, (statusMsg as { message_id: number }).message_id);
    const fileName = `${video.title}.mp4`.replace(/[<>:"/\\|?*]/g, "");
    await ctx.replyWithVideo(
      { source: video.buffer, filename: fileName },
      {
        caption: `🎬 <b>${video.title}</b>\n\n✅ Pro Master AI`,
        parse_mode: "HTML",
      }
    );
  } catch (err) {
    logger.error({ err }, "yt_video error");
    await ctx.reply("❌ Video yuklab bo'lmadi (hajm juda katta bo'lishi mumkin).");
  }
});

bot.action(/^yt_shazam:(.+)$/, async (ctx) => {
  const videoId = ctx.match[1];
  await ctx.answerCbQuery("🎵 Qo'shiq aniqlanmoqda...");
  await ctx.editMessageReplyMarkup(undefined);

  const statusMsg = await ctx.reply("🎵 Qo'shiq aniqlanmoqda (Shazam)...");
  try {
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const audio = await downloadYouTubeAudio(videoUrl);
    if (!audio) {
      await ctx.telegram.editMessageText(ctx.chat!.id, (statusMsg as { message_id: number }).message_id, undefined, "❌ Audio yuklab bo'lmadi.");
      return;
    }
    const songInfo = await identifyAudioWithGemini(audio.buffer, "audio/mpeg");
    if (songInfo) {
      await ctx.telegram.deleteMessage(ctx.chat!.id, (statusMsg as { message_id: number }).message_id);
      await ctx.reply(
        `🎵 <b>Qo'shiq aniqlandi!</b>\n\n🎤 <b>Artist:</b> ${songInfo.artist}\n📀 <b>Nomi:</b> ${songInfo.title}\n\n⏬ MP3 yuklanmoqda...`,
        { parse_mode: "HTML" }
      );
      await downloadAndSendMP3(ctx, songInfo.title, songInfo.artist);
    } else {
      await ctx.telegram.editMessageText(
        ctx.chat!.id,
        (statusMsg as { message_id: number }).message_id,
        undefined,
        `🎵 <b>${audio.title}</b>\n👤 ${audio.author}\n\n💡 Qo'shiq aniqlanmadi, lekin ushbu YouTube video ma'lumotlarini topdim.`,
        { parse_mode: "HTML" }
      );
    }
  } catch (err) {
    logger.error({ err }, "yt_shazam error");
    await ctx.reply("❌ Qo'shiqni aniqlab bo'lmadi.");
  }
});

bot.on(message("sticker"), async (ctx) => {
  await ctx.reply("😄 Chiroyli stiker! Savolingizni yozing yoki rasm/link yuboring.");
});

bot.catch((err: unknown, ctx: Context) => {
  logger.error({ err, update: ctx.update }, "Bot error");
});

export function startBot(): void {
  bot.launch({ dropPendingUpdates: true });
  const domain = process.env.REPLIT_DEV_DOMAIN;
  if (domain) {
    logger.info(`🌐 Bot monitoring URL: https://${domain}/api/healthz`);
  }
  logger.info("🤖 Pro Master AI Telegram Bot ishga tushdi!");
  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
