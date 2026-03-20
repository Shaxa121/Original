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

const WELCOME_MESSAGE = `🤖 *Pro Master AI Bot*ga xush kelibsiz!

Men quyidagilarni qila olaman:

📸 *Rasm tahlili* — Rasm yuboring, undagi hamma narsani tahlil qilaman

💬 *AI suhbat* — Har qanday savolingizga professional javob beraman

🎵 *Shazam* — Ovoz xabar yuboring, qo'shiqni aniqlab MP3 shaklida yuboraman

🔍 *Qo'shiq izlash* — /song [qo'shiq nomi] buyrug'i bilan qo'shiq toping

Boshlash uchun menga xabar yozing yoki rasm yuboring! 🚀`;

const HELP_MESSAGE = `📋 *Buyruqlar ro'yxati:*

/start — Botni ishga tushirish
/help — Yordam
/song [nom] — Qo'shiq izlash va MP3 yuklab olish

*Qo'shimcha imkoniyatlar:*
• 📸 Rasm yuboring → AI tahlil qiladi
• 🎤 Ovoz/audio yuboring → Shazam orqali aniqlaydi
• 💬 Matn yozing → AI javob beradi
• ❓ Savollar → Pro Master AI javob beradi`;

async function downloadTelegramFile(fileId: string): Promise<Buffer> {
  const fileLink = await bot.telegram.getFileLink(fileId);
  const response = await axios.get(fileLink.href, {
    responseType: "arraybuffer",
  });
  return Buffer.from(response.data);
}

async function analyzeImageWithGemini(
  imageBuffer: Buffer,
  mimeType: string,
  userQuestion?: string
): Promise<string> {
  const prompt = userQuestion
    ? `Foydalanuvchi bu rasm haqida savolni berdi: "${userQuestion}"\n\nRasmni diqqat bilan tahlil qilib, savolga to'liq va aniq javob bering. O'zbekcha javob bering.`
    : `Bu rasmni professional tarzda tahlil qiling:\n1. Rasmda nima ko'ryapsiz?\n2. Muhim detallar va tafsilotlar\n3. Rang va kompozitsiya\n4. Qiziqarli tomonlar\n\nO'zbekcha javob bering.`;

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [
      {
        role: "user",
        parts: [
          {
            inlineData: {
              mimeType: mimeType as "image/jpeg" | "image/png" | "image/webp",
              data: imageBuffer.toString("base64"),
            },
          },
          { text: prompt },
        ],
      },
    ],
    config: { maxOutputTokens: 8192 },
  });

  return response.text ?? "Rasmni tahlil qilishda xatolik yuz berdi.";
}

async function identifyAudioWithGemini(audioBuffer: Buffer, mimeType: string): Promise<{ title: string; artist: string } | null> {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: mimeType as "audio/ogg" | "audio/mpeg" | "audio/mp4",
                data: audioBuffer.toString("base64"),
              },
            },
            {
              text: `Ushbu audio faylni tinglang va quyidagi formatda FAQAT JSON ko'rinishida javob bering (boshqa hech narsa yozmang):
{"title": "qo'shiq nomi", "artist": "artist nomi"}

Agar bu qo'shiq emas yoki aniqlay olmasangiz, quyidagi JSON yuboring:
{"title": null, "artist": null}`,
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
    if (parsed.title && parsed.artist) {
      return { title: parsed.title, artist: parsed.artist };
    }
    return null;
  } catch (err) {
    logger.warn({ err }, "Gemini audio identification failed");
    return null;
  }
}

async function chatWithGemini(
  userMessage: string,
  chatHistory: Array<{ role: string; text: string }>
): Promise<string> {
  const systemPrompt = `Sen "Pro Master AI" nomli professional yordamchi botsan. 
Xususiyatlaringiz:
- Har qanday savolga chuqur va professional javob bering
- O'zbek tilida muloqot qiling (agar foydalanuvchi boshqa tilda yozsa, o'sha tilda javob bering)
- Emoji ishlatib xabarlarni qiziqarli qiling
- Faktlarni to'g'ri va aniq yetkazib bering
- Kod yozishda, matematika, fan, madaniyat va boshqa barcha sohalarda yordam bering`;

  const contents = [
    {
      role: "user" as const,
      parts: [{ text: systemPrompt }],
    },
    {
      role: "model" as const,
      parts: [{ text: "Tushundim! Men Pro Master AI yordamchiman." }],
    },
    ...chatHistory.map((h) => ({
      role: (h.role === "assistant" ? "model" : "user") as "user" | "model",
      parts: [{ text: h.text }],
    })),
    {
      role: "user" as const,
      parts: [{ text: userMessage }],
    },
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
    `⏬ *${artist} - ${songTitle}* yuklanmoqda...`,
    { parse_mode: "Markdown" }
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
    const videoId = video.id;
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

    const info = await ytdl.getInfo(videoUrl);
    const audioFormat = ytdl.chooseFormat(info.formats, {
      quality: "highestaudio",
      filter: "audioonly",
    });

    if (!audioFormat?.url) {
      await ctx.telegram.editMessageText(
        ctx.chat!.id,
        (statusMsg as { message_id: number }).message_id,
        undefined,
        "❌ Audiofaylni yuklab bo'lmadi."
      );
      return;
    }

    const audioResponse = await axios.get(audioFormat.url, {
      responseType: "arraybuffer",
      timeout: 60000,
      maxContentLength: 50 * 1024 * 1024,
    });

    const audioBuffer = Buffer.from(audioResponse.data);

    await ctx.telegram.deleteMessage(
      ctx.chat!.id,
      (statusMsg as { message_id: number }).message_id
    );

    const fileName = `${artist} - ${songTitle}.mp3`.replace(/[<>:"/\\|?*]/g, "");

    await ctx.replyWithAudio(
      { source: audioBuffer, filename: fileName },
      {
        title: songTitle,
        performer: artist,
        caption: `🎵 *${songTitle}*\n👤 *${artist}*\n\n✅ Pro Master AI tomonidan yuborildi`,
        parse_mode: "Markdown",
      }
    );
  } catch (err) {
    logger.error({ err }, "Error sending MP3");
    try {
      await ctx.telegram.editMessageText(
        ctx.chat!.id,
        (statusMsg as { message_id: number }).message_id,
        undefined,
        "❌ MP3 yuborishda xatolik yuz berdi. Qaytadan urinib ko'ring."
      );
    } catch {
      await ctx.reply("❌ MP3 yuborishda xatolik yuz berdi.");
    }
  }
}

const userChatHistory = new Map<
  number,
  Array<{ role: string; text: string }>
>();

bot.start((ctx) => {
  const name = ctx.from.first_name ?? "Foydalanuvchi";
  ctx.replyWithMarkdown(`👋 Salom, *${name}*!\n\n${WELCOME_MESSAGE}`);
});

bot.help((ctx) => {
  ctx.replyWithMarkdown(HELP_MESSAGE);
});

bot.command("song", async (ctx) => {
  const query = ctx.message.text.replace("/song", "").trim();
  if (!query) {
    await ctx.reply(
      "🎵 Qo'shiq nomini kiriting:\n\n/song Dilnoza Yusupova Yo'llar\n/song Michael Jackson Thriller"
    );
    return;
  }

  const statusMsg = await ctx.reply(`🔍 *"${query}"* qidirilmoqda...`, {
    parse_mode: "Markdown",
  });

  try {
    const results = await YoutubeSearchApi.GetListByKeyword(
      `${query} audio official`,
      false,
      5
    );

    if (!results?.items?.length) {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "❌ Hech narsa topilmadi. Boshqa nom bilan qidiring."
      );
      return;
    }

    const video = results.items[0];
    const videoId = video.id;
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const videoTitle = video.title ?? query;

    await ctx.telegram.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      undefined,
      `⏬ *${videoTitle}* yuklanmoqda...`,
      { parse_mode: "Markdown" }
    );

    const info = await ytdl.getInfo(videoUrl);
    const audioFormat = ytdl.chooseFormat(info.formats, {
      quality: "highestaudio",
      filter: "audioonly",
    });

    if (!audioFormat?.url) {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "❌ Audiofaylni yuklab bo'lmadi."
      );
      return;
    }

    const audioResponse = await axios.get(audioFormat.url, {
      responseType: "arraybuffer",
      timeout: 60000,
      maxContentLength: 50 * 1024 * 1024,
    });

    const audioBuffer = Buffer.from(audioResponse.data);
    await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);

    const fileName = `${videoTitle}.mp3`.replace(/[<>:"/\\|?*]/g, "");
    await ctx.replyWithAudio(
      { source: audioBuffer, filename: fileName },
      {
        title: videoTitle,
        caption: `🎵 *${videoTitle}*\n\n✅ Pro Master AI tomonidan yuborildi`,
        parse_mode: "Markdown",
      }
    );
  } catch (err) {
    logger.error({ err }, "Error in /song command");
    try {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "❌ Xatolik yuz berdi. Qaytadan urinib ko'ring."
      );
    } catch {
      await ctx.reply("❌ Xatolik yuz berdi.");
    }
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
    const analysis = await analyzeImageWithGemini(
      fileBuffer,
      "image/jpeg",
      caption
    );

    await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
    await ctx.replyWithMarkdown(`🖼️ *Rasm tahlili:*\n\n${analysis}`);
  } catch (err) {
    logger.error({ err }, "Error analyzing photo");
    await ctx.reply("❌ Rasmni tahlil qilishda xatolik yuz berdi.");
  }
});

bot.on(message("voice"), async (ctx) => {
  const statusMsg = await ctx.reply(
    "🎵 Ovoz xabari tahlil qilinmoqda...\n⏳ Iltimos kuting..."
  );

  try {
    const voice = ctx.message.voice;

    if (voice.duration > 30) {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "⚠️ Ovoz xabari juda uzun. 30 soniyadan qisqa yuboring."
      );
      return;
    }

    const audioBuffer = await downloadTelegramFile(voice.file_id);
    const mimeType = "audio/ogg";

    await ctx.telegram.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      undefined,
      "🎵 Qo'shiq aniqlanmoqda... (Shazam)"
    );

    const songInfo = await identifyAudioWithGemini(audioBuffer, mimeType);

    if (songInfo) {
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
      await ctx.replyWithMarkdown(
        `🎵 *Qo'shiq aniqlandi!*\n\n🎤 *Artist:* ${songInfo.artist}\n📀 *Nomi:* ${songInfo.title}\n\n⏬ MP3 yuklanmoqda...`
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
  const title = audio.title;
  const performer = audio.performer;

  if (title && performer) {
    await downloadAndSendMP3(ctx, title, performer);
    return;
  }

  if (title) {
    await downloadAndSendMP3(ctx, title, "");
    return;
  }

  const statusMsg = await ctx.reply(
    "🎵 Qo'shiq aniqlanmoqda...\n⏳ Iltimos kuting..."
  );

  try {
    const audioBuffer = await downloadTelegramFile(audio.file_id);
    const mimeType = (audio.mime_type as "audio/mpeg" | "audio/mp4") ?? "audio/mpeg";

    const songInfo = await identifyAudioWithGemini(audioBuffer, mimeType);

    if (songInfo) {
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
      await ctx.replyWithMarkdown(
        `🎵 *Qo'shiq aniqlandi!*\n\n🎤 *Artist:* ${songInfo.artist}\n📀 *Nomi:* ${songInfo.title}`
      );
      await downloadAndSendMP3(ctx, songInfo.title, songInfo.artist);
    } else {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        "🤔 Qo'shiqni aniqlab bo'lmadi.\n\n/song buyrug'i bilan qo'shiqni izlang."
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
      const validMime = mime.startsWith("image/") ? mime : "image/jpeg";
      const analysis = await analyzeImageWithGemini(fileBuffer, validMime);
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id);
      await ctx.replyWithMarkdown(`🖼️ *Rasm tahlili:*\n\n${analysis}`);
    } catch (err) {
      logger.error({ err }, "Error analyzing document image");
      await ctx.reply("❌ Rasmni tahlil qilishda xatolik yuz berdi.");
    }
  } else {
    await ctx.reply(
      "📁 Ushbu fayl turini qo'llab-quvvatlamayman.\n\nRasm yooki audio fayl yuboring."
    );
  }
});

bot.on(message("text"), async (ctx) => {
  const userText = ctx.message.text;
  const userId = ctx.from.id;

  if (userText.startsWith("/")) return;

  await ctx.sendChatAction("typing");

  if (!userChatHistory.has(userId)) {
    userChatHistory.set(userId, []);
  }

  const history = userChatHistory.get(userId)!;

  try {
    const response = await chatWithGemini(userText, history);

    history.push({ role: "user", text: userText });
    history.push({ role: "assistant", text: response });

    if (history.length > 20) {
      history.splice(0, 2);
    }

    await ctx.replyWithMarkdown(response);
  } catch (err) {
    logger.error({ err }, "Error generating AI response");
    await ctx.reply(
      "❌ Javob yaratishda xatolik yuz berdi. Qaytadan urinib ko'ring."
    );
  }
});

bot.on(message("sticker"), async (ctx) => {
  await ctx.reply(
    "😄 Chiroyli stiker! Savolingizni yozing yoki rasm yuboring."
  );
});

bot.catch((err: unknown, ctx: Context) => {
  logger.error({ err, update: ctx.update }, "Bot error");
});

export function startBot(): void {
  bot.launch({ dropPendingUpdates: true });
  logger.info("🤖 Pro Master AI Telegram Bot ishga tushdi!");
  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
