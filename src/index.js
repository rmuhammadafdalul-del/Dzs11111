
require("dotenv").config();

const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  PermissionFlagsBits, ChannelType, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder,
  TextInputStyle, EmbedBuilder
} = require("discord.js");
const Database = require("better-sqlite3");
const fs = require("fs");
const path = require("path");

function need(name) {
  if (!process.env[name] || process.env[name].trim() === "") {
    console.error(`[CONFIG ERROR] Missing Railway Variable: ${name}`);
    return false;
  }
  return true;
}

if (!need("DISCORD_TOKEN")) process.exit(1);
if (!need("GUILD_ID")) process.exit(1);
if (!need("ORDER_CATEGORY_ID")) process.exit(1);
if (!need("TESTIMONI_CHANNEL_ID")) process.exit(1);
if (!need("STAFF_ROLE_ID")) process.exit(1);

const ORDER_CATEGORY_ID = process.env.ORDER_CATEGORY_ID.trim();
const TESTIMONI_CHANNEL_ID = process.env.TESTIMONI_CHANNEL_ID.trim();

// V8.1 FINAL: panel/create-ticket berada di Category ORDER, sedangkan ticket
// aktual WAJIB masuk ke Category khusus sesuai jenis commission.
const TICKET_CATEGORY_IDS = {
  skin: process.env.TICKET_SKIN_CATEGORY_ID?.trim(),
  animasi: process.env.TICKET_ANIMASI_CATEGORY_ID?.trim(),
  logo: process.env.TICKET_LOGO_CATEGORY_ID?.trim(),
  render: process.env.TICKET_RENDER_CATEGORY_ID?.trim(),
  art: process.env.TICKET_ART_CATEGORY_ID?.trim()
};

for (const [category, id] of Object.entries(TICKET_CATEGORY_IDS)) {
  if (!id) {
    console.error(`[CONFIG ERROR] Missing Railway Variable: TICKET_${category.toUpperCase()}_CATEGORY_ID`);
    process.exit(1);
  }
}

const DATA_DIR = path.resolve(process.env.DATA_DIR || "./data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, "commission.sqlite");
const db = new Database(DB_PATH);
db.pragma("journal_mode=WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS counters(
  guild_id TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS panels(
  guild_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS item_panels(
  guild_id TEXT NOT NULL,
  category TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  PRIMARY KEY(guild_id, category)
);
CREATE TABLE IF NOT EXISTS tickets(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel_id TEXT UNIQUE NOT NULL,
  seq INTEGER NOT NULL,
  order_id TEXT NOT NULL,
  category TEXT NOT NULL,
  size TEXT,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  worker_id TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS anti_link_channels(
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  enabled_at TEXT NOT NULL,
  PRIMARY KEY(guild_id, channel_id)
);
-- V8.16 Image Ban: target bisa berupa category (mencakup semua channel di dalamnya) atau channel.
CREATE TABLE IF NOT EXISTS image_ban_targets(
  guild_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  enabled_at TEXT NOT NULL,
  PRIMARY KEY(guild_id, target_id)
);
CREATE TABLE IF NOT EXISTS reviews(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  worker_id TEXT,
  category TEXT NOT NULL,
  rating INTEGER NOT NULL,
  comment TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);

// V8.12: per-commission ticket numbering. Each commission category has its own
// active queue: Skin, Animasi, Render, Logo and Art can each have DZS-0001,
// DZS-0002, ... simultaneously. Historical/completed orders are kept separately.
function migratePerCommissionNumbering() {
  const ticketSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tickets'").get()?.sql || "";
  if (/order_id\s+TEXT\s+UNIQUE/i.test(ticketSql)) {
    db.exec(`
      ALTER TABLE tickets RENAME TO tickets_old_v812;
      CREATE TABLE tickets(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        channel_id TEXT UNIQUE NOT NULL,
        seq INTEGER NOT NULL,
        order_id TEXT NOT NULL,
        category TEXT NOT NULL,
        size TEXT,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        worker_id TEXT,
        created_at TEXT NOT NULL,
        closed_at TEXT,
        completed_order_id TEXT
      );
      INSERT INTO tickets(id,guild_id,user_id,channel_id,seq,order_id,category,size,description,status,worker_id,created_at,closed_at,completed_order_id)
      SELECT id,guild_id,user_id,channel_id,seq,order_id,category,size,description,status,worker_id,created_at,closed_at,completed_order_id
      FROM tickets_old_v812;
      DROP TABLE tickets_old_v812;
    `);
  }

  const reviewSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='reviews'").get()?.sql || "";
  if (/order_id\s+TEXT\s+UNIQUE/i.test(reviewSql)) {
    db.exec(`
      ALTER TABLE reviews RENAME TO reviews_old_v812;
      CREATE TABLE reviews(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        worker_id TEXT,
        category TEXT NOT NULL,
        rating INTEGER NOT NULL,
        comment TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(guild_id, category, order_id)
      );
      INSERT INTO reviews(id,guild_id,user_id,order_id,worker_id,category,rating,comment,created_at)
      SELECT id,guild_id,user_id,order_id,worker_id,category,rating,comment,created_at
      FROM reviews_old_v812;
      DROP TABLE reviews_old_v812;
    `);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tickets_active_category ON tickets(guild_id, category, status, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_guild_category_order
      ON reviews(guild_id, category, order_id);
  `);
}
migratePerCommissionNumbering();

// V7.5 MULTI-TICKET: customer sekarang boleh mempunyai beberapa ticket/order sekaligus.
// Hapus constraint lama yang membatasi 1 ticket aktif per user agar database
// lama juga otomatis ikut mendukung multi-order.
db.exec(`DROP INDEX IF EXISTS one_active_ticket_per_user;`);
try { db.exec("ALTER TABLE tickets ADD COLUMN completed_order_id TEXT"); } catch (_) {}
// Persist feedback submission time so 15-second ticket cleanup survives restarts.
try { db.exec("ALTER TABLE tickets ADD COLUMN feedback_submitted_at TEXT"); } catch (_) {}

const now = () => new Date().toISOString();
const orderId = n => `DZS-${String(n).padStart(4, "0")}`;
const ticketByChannel = id => db.prepare(
  "SELECT * FROM tickets WHERE channel_id=?"
).get(id);
const ticketByOrder = (guild, oid, category = null) => {
  if (category) {
    return db.prepare("SELECT * FROM tickets WHERE guild_id=? AND category=? AND order_id=?").get(guild, category, oid);
  }
  return db.prepare("SELECT * FROM tickets WHERE guild_id=? AND order_id=? ORDER BY id DESC LIMIT 1").get(guild, oid);
};
const isStaff = member =>
  member &&
  (member.permissions.has(PermissionFlagsBits.Administrator) ||
   member.roles.cache.has(process.env.STAFF_ROLE_ID));

const ART_OPTIONS = {
  half_chiby_solo: "HALF BODY — CHIBY SOLO",
  half_chiby_duo: "HALF BODY — CHIBY DUO",
  half_dewasa_solo: "HALF BODY — DEWASA SOLO",
  half_dewasa_duo: "HALF BODY — DEWASA DUO",
  half_vtuber_chiby: "HALF BODY — VTUBER CHIBY",
  half_vtuber_dewasa: "HALF BODY — VTUBER DEWASA",
  full_chiby_solo: "FULL BODY — CHIBY SOLO",
  full_chiby_duo: "FULL BODY — CHIBY DUO",
  full_dewasa_solo: "FULL BODY — DEWASA SOLO",
  full_dewasa_duo: "FULL BODY — DEWASA DUO",
  full_vtuber_chiby: "FULL BODY — VTUBER CHIBY",
  full_vtuber_dewasa: "FULL BODY — VTUBER DEWASA"
};

const commissionLabel = t => {
  if (!t.size) return t.category.toUpperCase();
  if (t.category === "animasi") {
    const names = { basic: "BASIC STYLE", medium: "MEDIUM STYLE", hight: "HIGHT STYLE", l2d: "L2D MINECRAFT/ART" };
    return `ANIMASI ${names[t.size] || t.size.toUpperCase()}`;
  }
  if (t.category === "art") return `ART — ${ART_OPTIONS[t.size] || t.size.toUpperCase()}`;
  return `${t.category.toUpperCase()} ${t.size}`;
};

const nextNumber = db.transaction((guildId, category) => {
  const row = db.prepare(`
    SELECT COUNT(*) AS count
    FROM tickets
    WHERE guild_id=? AND category=? AND status IN ('open','progress','waiting')
  `).get(guildId, category);
  return Number(row?.count || 0) + 1;
});

// Compact ONLY the active queue of one commission category.
// Example: if Skin has DZS-0001, DZS-0002, DZS-0003 and DZS-0001 is completed,
// the remaining Skin tickets become DZS-0001 and DZS-0002. Other categories
// keep their own independent numbering. If a category has no active tickets,
// the next new ticket starts again at DZS-0001.
async function compactActiveTickets(guildId, category = null) {
  const categories = category ? [category] : Object.keys(TICKET_CATEGORY_IDS);

  for (const cat of categories) {
    const active = db.prepare(`
      SELECT * FROM tickets
      WHERE guild_id=? AND category=? AND status IN ('open','progress','waiting')
      ORDER BY created_at ASC, id ASC
    `).all(guildId, cat);

    const tx = db.transaction(rows => {
      for (const t of rows) {
        db.prepare("UPDATE tickets SET order_id=? WHERE id=?")
          .run(`TMP-${cat}-${t.id}-${Date.now()}`, t.id);
      }
      rows.forEach((t, i) => {
        const n = i + 1;
        db.prepare("UPDATE tickets SET seq=?, order_id=? WHERE id=?")
          .run(n, orderId(n), t.id);
      });
    });
    tx(active);

    for (const t of active) {
      const latest = db.prepare("SELECT order_id FROM tickets WHERE id=?").get(t.id);
      const channel = client.channels.cache.get(t.channel_id) ||
        await client.channels.fetch(t.channel_id).catch(() => null);
      if (channel && latest) {
        await channel.setName(`ticket-${latest.order_id.toLowerCase()}`).catch(() => {});
        await channel.setTopic(`${latest.order_id} | ${categoryLabel(t)} | ${t.user_id}`).catch(() => {});
      }
    }
  }
}

function archiveOrderId(t) {
  return `ARCHIVED-${t.id}-${Date.now()}`;
}

function commissionPanel() {
  return new EmbedBuilder()
    .setTitle("🎨 DZS COMMISSION")
    .setDescription(
      "Pilih jenis pembelian di menu bawah.\n\n" +
      "🧑‍🎨 **SKIN** — 64 / 128 / 256 / 512\n" +
      "🖼️ **RENDER**\n" +
      "🎨 **LOGO**\n" +
      "🎞️ **ANIMASI**\n" +
      "🎨 **ART** — Half Body / Full Body\n\n" +
      "Nomor order otomatis: **DZS-0001**, **DZS-0002**, dst."
    )
    .setFooter({ text: "DZS Commission System" });
}

function categoryMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("dzs_category")
      .setPlaceholder("🛒 Pilih jenis pembelian...")
      .addOptions(
        {
          label: "SKIN",
          description: "Minecraft Skin 64 / 128 / 256 / 512",
          value: "skin",
          emoji: "🧑‍🎨"
        },
        {
          label: "RENDER",
          description: "Minecraft / character render",
          value: "render",
          emoji: "🖼️"
        },
        {
          label: "LOGO",
          description: "Logo / branding",
          value: "logo",
          emoji: "🎨"
        },
        {
          label: "ANIMASI",
          description: "Animation commission",
          value: "animasi",
          emoji: "🎞️"
        },
        {
          label: "ART",
          description: "Art Half Body / Full Body",
          value: "art",
          emoji: "🎨"
        }
      )
  );
}

function sizeMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("dzs_size")
      .setPlaceholder("🧑‍🎨 Pilih ukuran skin...")
      .addOptions(
        {
          label: "SKIN 64",
          description: "Minecraft skin 64×64",
          value: "64",
          emoji: "🟨"
        },
        {
          label: "SKIN 128",
          description: "Minecraft skin 128×128",
          value: "128",
          emoji: "🟨"
        },
        {
          label: "SKIN 256",
          description: "Minecraft skin 256×256",
          value: "256",
          emoji: "🟨"
        },
        {
          label: "SKIN 512",
          description: "Minecraft skin 512×512",
          value: "512",
          emoji: "🟨"
        }
      )
  );
}

function skinSizeSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("dzs_skin_size_select")
      .setPlaceholder("🧑‍🎨 Pilih ukuran skin...")
      .addOptions(
        { label: "64×64", description: "Buat order Skin 64×64 • Multi-ticket", value: "64", emoji: "🟨" },
        { label: "128×128", description: "Buat order Skin 128×128 • Multi-ticket", value: "128", emoji: "🟨" },
        { label: "256×256", description: "Buat order Skin 256×256 • Multi-ticket", value: "256", emoji: "🟨" },
        { label: "512×512", description: "Buat order Skin 512×512 • Multi-ticket", value: "512", emoji: "🟨" }
      )
  );
}

function animationStyleSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("dzs_animation_style_select")
      .setPlaceholder("🎞️ Pilih kasta animasi...")
      .addOptions(
        {
          label: "Basic Style",
          description: "Max 30 detik • Custom map/model • Basic Lighting",
          value: "basic",
          emoji: "🟢"
        },
        {
          label: "Medium Style",
          description: "Durasi 1 menit • Max 4 Char • Medium Lighting",
          value: "medium",
          emoji: "🟡"
        },
        {
          label: "Hight Style",
          description: "Skin 256x/512x • Full Lighting • Fog & Rays",
          value: "hight",
          emoji: "🔴"
        },
        {
          label: "L2D Minecraft/Art",
          description: "Render Art 50k–80k • Render Manip 30k–50k • Art 60k–120k",
          value: "l2d",
          emoji: "🖼️"
        }
      )
  );
}

function artTypeSelectMenus() {
  const half = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("dzs_art_half_select")
      .setPlaceholder("🖌️ Pilih Art Half Body...")
      .addOptions(
        { label: "Chiby Solo", description: "Art Half Body", value: "half_chiby_solo", emoji: "🖌️" },
        { label: "Chiby Duo", description: "Art Half Body", value: "half_chiby_duo", emoji: "🖌️" },
        { label: "Dewasa Solo", description: "Art Half Body", value: "half_dewasa_solo", emoji: "🖌️" },
        { label: "Dewasa Duo", description: "Art Half Body", value: "half_dewasa_duo", emoji: "🖌️" },
        { label: "VTuber Chiby", description: "Art Half Body", value: "half_vtuber_chiby", emoji: "🖌️" },
        { label: "VTuber Dewasa", description: "Art Half Body", value: "half_vtuber_dewasa", emoji: "🖌️" }
      )
  );
  const full = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("dzs_art_full_select")
      .setPlaceholder("🎨 Pilih Art Full Body...")
      .addOptions(
        { label: "Chiby Solo", description: "Art Full Body", value: "full_chiby_solo", emoji: "🎨" },
        { label: "Chiby Duo", description: "Art Full Body", value: "full_chiby_duo", emoji: "🎨" },
        { label: "Dewasa Solo", description: "Art Full Body", value: "full_dewasa_solo", emoji: "🎨" },
        { label: "Dewasa Duo", description: "Art Full Body", value: "full_dewasa_duo", emoji: "🎨" },
        { label: "VTuber Chiby", description: "Art Full Body", value: "full_vtuber_chiby", emoji: "🎨" },
        { label: "VTuber Dewasa", description: "Art Full Body", value: "full_vtuber_dewasa", emoji: "🎨" }
      )
  );
  return [half, full];
}

// Backward-compatible alias for older code paths.
function artTypeSelectMenu() {
  return artTypeSelectMenus()[0];
}

function itemPanelComponents(category) {
  if (category === "skin") return [skinSizeSelectMenu()];
  if (category === "animasi") return [animationStyleSelectMenu()];
  if (category === "art") return artTypeSelectMenus();
  return [itemPanelButton(category)];
}

function ticketEmbed(t) {
  const status = {
    open: "🟢 Open",
    progress: "🟡 Progress",
    waiting: "🟠 Waiting",
    completed: "🟣 Completed"
  }[t.status] || t.status;

  return new EmbedBuilder()
    .setTitle(`🎫 ${t.order_id}`)
    .setDescription(
      `**Pembelian:** ${commissionLabel(t)}\n` +
      `**Customer:** <@${t.user_id}>\n` +
      `**Status:** ${status}\n` +
      `**Worker:** ${t.worker_id ? `<@${t.worker_id}>` : "Belum di-claim"}\n\n` +
      `**Request / Detail:**\n${t.description}`
    )
    .setFooter({ text: "DZS Commission System" });
}

function ticketControls() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("dzs_claim")
        .setLabel("👨‍💻 Claim")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("dzs_progress")
        .setLabel("🟡 Progress")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("dzs_waiting")
        .setLabel("🟠 Waiting")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("dzs_completed")
        .setLabel("🟣 Completed")
        .setStyle(ButtonStyle.Success)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("dzs_close")
        .setLabel("🔒 Close Ticket")
        .setStyle(ButtonStyle.Danger)
    )
  ];
}

function ratingButtons(ticketId) {
  return new ActionRowBuilder().addComponents(
    ...[1, 2, 3, 4, 5].map(n =>
      new ButtonBuilder()
        .setCustomId(`dzs_rate_${ticketId}_${n}`)
        .setLabel(`${n} ⭐`)
        .setStyle(ButtonStyle.Primary)
    )
  );
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
});

const commands = [
  new SlashCommandBuilder()
    .setName("setup-commission")
    .setDescription("Pasang panel order commission per item. Customer dapat membuat beberapa order.")
    .addSubcommand(s => s.setName("skin").setDescription("Pasang panel commission Skin."))
    .addSubcommand(s => s.setName("render").setDescription("Pasang panel commission Render."))
    .addSubcommand(s => s.setName("logo").setDescription("Pasang panel commission Logo."))
    .addSubcommand(s => s.setName("animasi").setDescription("Pasang panel commission Animasi."))
    .addSubcommand(s => s.setName("art").setDescription("Pasang panel commission Art.")),
  new SlashCommandBuilder()
    .setName("anti-link")
    .setDescription("Atur Anti-Link secara terpisah untuk setiap channel.")
    .addSubcommand(s => s.setName("enable").setDescription("Aktifkan Anti-Link pada channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Channel yang dilindungi.").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("disable").setDescription("Nonaktifkan Anti-Link pada channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Channel yang diizinkan mengirim link.").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("list").setDescription("Lihat daftar channel dengan Anti-Link aktif.")),
  new SlashCommandBuilder()
    .setName("image-ban")
    .setDescription("Larang pengiriman gambar di category atau channel tertentu.")
    .addSubcommand(s => s.setName("enable").setDescription("Aktifkan Image Ban pada category atau channel.")
      .addChannelOption(o => o.setName("target").setDescription("Category atau channel text yang dilarang mengirim gambar.").addChannelTypes(ChannelType.GuildText, ChannelType.GuildCategory).setRequired(true)))
    .addSubcommand(s => s.setName("disable").setDescription("Nonaktifkan Image Ban pada category atau channel.")
      .addChannelOption(o => o.setName("target").setDescription("Category atau channel text yang diizinkan mengirim gambar.").addChannelTypes(ChannelType.GuildText, ChannelType.GuildCategory).setRequired(true)))
    .addSubcommand(s => s.setName("list").setDescription("Lihat daftar category dan channel dengan Image Ban aktif.")),
  new SlashCommandBuilder()
    .setName("setup-feedback")
    .setDescription("Pasang panel informasi feedback."),
  new SlashCommandBuilder()
    .setName("qris")
    .setDescription("Tampilkan QRIS sesuai jenis commission.")
    .addSubcommand(s => s.setName("skin").setDescription("Tampilkan QRIS untuk commission Skin."))
    .addSubcommand(s => s.setName("animasi").setDescription("Tampilkan QRIS untuk commission Animasi."))
    .addSubcommand(s => s.setName("render").setDescription("Tampilkan QRIS untuk commission Render."))
    .addSubcommand(s => s.setName("logo").setDescription("Tampilkan QRIS untuk commission Logo."))
    .addSubcommand(s => s.setName("art").setDescription("Tampilkan QRIS untuk commission Art.")),
  new SlashCommandBuilder()
    .setName("claim-ticket")
    .setDescription("Claim ticket ini."),
  new SlashCommandBuilder()
    .setName("cabut")
    .setDescription("Lepas claim Worker dari ticket.")
    .addStringOption(o =>
      o.setName("ticket")
       .setDescription("Nama ticket / Order ID, contoh: DZS-0001")
       .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("order-status")
    .setDescription("Ubah status ticket.")
    .addStringOption(o =>
      o.setName("status")
       .setDescription("Status ticket")
       .setRequired(true)
       .addChoices(
         { name: "Open", value: "open" },
         { name: "Progress", value: "progress" },
         { name: "Waiting", value: "waiting" },
         { name: "Completed", value: "completed" }
       )
    ),
  new SlashCommandBuilder()
    .setName("close-ticket")
    .setDescription("Selesaikan ticket."),
  new SlashCommandBuilder()
    .setName("stats")
    .setDescription("Lihat statistik feedback."),
  new SlashCommandBuilder()
    .setName("myfeedback")
    .setDescription("Lihat feedback milikmu.")
].map(x => x.toJSON());

function itemPanel(category) {
  const panels = {
    skin: {
      emoji: "🧑‍🎨", title: "🧑‍🎨 DZS COMMISSION — SKIN",
      desc: "Pesan **Minecraft Skin** sesuai ukuran yang kamu butuhkan.\n\n📐 **Pilih ukuran skin pada menu di bawah:**\n• 64×64\n• 128×128\n• 256×256\n• 512×512\n\n🔄 **Multi-Ticket:** Kamu dapat membuat beberapa order Skin sekaligus. Setelah satu order dibuat, menu akan kembali siap dipakai untuk membuat order berikutnya."
    },
    render: {
      emoji: "🖼️", title: "🖼️ DZS COMMISSION — RENDER",
      desc: "Pesan **Minecraft / Character Render** untuk kebutuhanmu.\n\nKlik tombol di bawah untuk membuat order."
    },
    logo: {
      emoji: "🎨", title: "🎨 DZS COMMISSION — LOGO",
      desc: "Pesan **Logo / Branding** custom.\n\nKlik tombol di bawah untuk membuat order."
    },
    animasi: {
      emoji: "🎞️", title: "🎞️ DZS COMMISSION — ANIMASI",
      desc: `**L2D Minecraft/Art**

**Pricelist:**
━━━━━━━━━━━━━━━━━━━━
**Render Art — 50k–80k**
• L2D berbasis Render Art
━━━━━━━━━━━━━━━━━━━━
**Render Manip — 30k–50k**
• L2D berbasis Render Manip
━━━━━━━━━━━━━━━━━━━━
**Art — 60k–120k**
• Berbasis karakter Anime/OC
━━━━━━━━━━━━━━━━━━━━

# Minecraft Animation!

**Pricelist:**
━━━━━━━━━━━━━━━━━━━━
**Basic Style — 2k/detik**
• Durasi maksimal 30 detik
• Request custom map/model
• Basic Lighting (shadow, bloom, glowing effect)
━━━━━━━━━━━━━━━━━━━━
**Medium Style — 7k/detik**
• Durasi hingga 1 menit
• Maksimal 4 karakter; karakter tambahan dikenakan 20k/karakter
• Medium Lighting (shadow, thermochromism, cloud)
━━━━━━━━━━━━━━━━━━━━
**High Style — 10k/detik**
• Mendukung skin 256×256 / 512×512
• Full Lighting (shadow, thermochromism, cloud, fog, rays)
━━━━━━━━━━━━━━━━━━━━

**Fighting Style Animation**
• Kualitas mengikuti kasta animasi yang dipilih.
• Contoh order fight scene: total 30 detik, terdiri dari 20 detik animasi biasa + 10 detik adegan fight.
━━━━━━━━━━━━━━━━━━━━

🛒 **Selamat berbelanja!**

🎞️ **Pilih kasta animasi pada menu di bawah:**`
    },
    art: {
      emoji: "🎨",
      title: "🎨 DZS COMMISSION — ART",
      desc: `**╔ PRINCE ART HALF BODY ╗**\n🎨 CHIBY SOLO\n🎨 CHIBY DUO\n🎨 DEWASA SOLO\n🎨 DEWASA DUO\n🎨 VTUBER CHIBY\n🎨 VTUBER DEWASA\n\n**╔ PRINCE ART FULL BODY ╗**\n🎨 CHIBY SOLO\n🎨 CHIBY DUO\n🎨 DEWASA SOLO\n🎨 DEWASA DUO\n🎨 VTUBER CHIBY\n🎨 VTUBER DEWASA\n\n🎨 **Pilih jenis Art pada menu di bawah:**`
    }
  };

  const data = panels[category];
  if (!data) {
    throw new Error(`Commission category tidak valid: ${String(category)}`);
  }

  return new EmbedBuilder()
    .setTitle(data.title)
    .setDescription(`${data.desc}\n\n🧾 Nomor order otomatis: **DZS-0001**, **DZS-0002**, dst.`)
    .setFooter({ text: "DZS Commission System" });
}

function itemPanelButton(category) {
  const labels = { skin: "🧑‍🎨 Order Skin", render: "🖼️ Order Render", logo: "🎨 Order Logo", animasi: "🎞️ Order Animasi", art: "🎨 Order Art" };
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`dzs_open_${category}`)
      .setLabel(labels[category])
      .setStyle(ButtonStyle.Primary)
  );
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout setelah ${ms / 1000} detik`)), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function saveOrUpdateItemPanel(interaction, category) {
  await interaction.deferReply({ ephemeral: true });
  const channel = interaction.channel;

  if (!channel || !channel.isTextBased()) {
    return interaction.editReply({ content: "❌ Jalankan command ini di text channel.", ephemeral: true });
  }

  if (!interaction.guild?.channels?.cache?.has(channel.id)) {
    return interaction.editReply({ content: "❌ Channel tidak ditemukan di server ini.", ephemeral: true });
  }

  // Panel commission wajib dipasang di channel yang berada di Category ORDER.
  if (channel.parentId !== ORDER_CATEGORY_ID) {
    return interaction.editReply({
      content: `❌ Jalankan /setup-commission **${category}** di channel yang berada di Category **ORDER**.`,
      ephemeral: true
    });
  }

  // ART sebelumnya dapat terlihat stuck karena proses membaca/mengedit panel lama
  // dapat menunggu terlalu lama pada channel private. Untuk ART, buat/update panel
  // langsung di channel saat ini dan jangan menunggu fetch pesan lama.
  const existing = db.prepare("SELECT * FROM item_panels WHERE guild_id=? AND category=?")
    .get(interaction.guildId, category);

  if (existing && existing.channel_id === channel.id) {
    try {
      const msg = await withTimeout(
        channel.messages.fetch(existing.message_id),
        5000,
        "Fetch panel lama"
      );
      await withTimeout(
        msg.edit({ embeds: [itemPanel(category)], components: itemPanelComponents(category) }),
        5000,
        "Edit panel"
      );
      return interaction.editReply({
        content: `✅ Panel **${category.toUpperCase()}** sudah diperbarui di <#${channel.id}>.\n🎫 Ticket akan dibuat di Category **${category.toUpperCase()}**.`,
        ephemeral: true
      });
    } catch (err) {
      console.warn(`⚠️ Panel lama ${category} tidak dapat diperbarui: ${err.message}`);
    }
  }

  let msg;
  try {
    msg = await withTimeout(
      channel.send({
        embeds: [itemPanel(category)],
        components: itemPanelComponents(category)
      }),
      8000,
      `Kirim panel ${category}`
    );
  } catch (err) {
    console.error(`❌ SETUP ${category.toUpperCase()} ERROR:`, err);
    return interaction.editReply({
      content: `❌ Panel **${category.toUpperCase()}** gagal dibuat.\n\n**Penyebab:** \`${String(err.message || err).slice(0, 900)}\`\n\nPastikan bot memiliki **View Channel**, **Send Messages**, **Embed Links**, dan **Use Application Commands** di channel ini.`,
      ephemeral: true
    });
  }

  db.prepare(`
    INSERT INTO item_panels(guild_id,category,channel_id,message_id) VALUES(?,?,?,?)
    ON CONFLICT(guild_id,category) DO UPDATE SET channel_id=excluded.channel_id,message_id=excluded.message_id
  `).run(interaction.guildId, category, channel.id, msg.id);

  return interaction.editReply({
    content: `✅ Panel **${category.toUpperCase()}** aktif di <#${channel.id}>.\n🎫 Ticket akan dibuat di Category **${category.toUpperCase()}**.`,
    ephemeral: true
  });
}

async function saveOrUpdateCommissionPanel(interaction) {
  const guildId = interaction.guildId;
  const channel = interaction.channel;
  if (!channel || !channel.isTextBased()) {
    return interaction.reply({ content: "❌ Jalankan command ini di text channel.", ephemeral: true });
  }

  const panel = db.prepare("SELECT * FROM panels WHERE guild_id=?").get(guildId);
  if (panel) {
    try {
      const oldChannel = interaction.guild.channels.cache.get(panel.channel_id) ||
        await interaction.guild.channels.fetch(panel.channel_id);
      if (oldChannel && oldChannel.isTextBased()) {
        const msg = await oldChannel.messages.fetch(panel.message_id);
        await msg.edit({ embeds: [commissionPanel()], components: [categoryMenu()] });

        // Kalau setup dijalankan di channel lain, pindahkan panel dengan membuat panel baru.
        if (oldChannel.id === channel.id) {
          return interaction.reply({
            content: `✅ Panel commission sudah diperbarui di <#${channel.id}>. Tidak perlu menjalankan /setup-commission lagi.`,
            ephemeral: true
          });
        }
      }
    } catch (_) {
      // Pesan lama sudah dihapus/tidak bisa diakses; buat panel baru di channel sekarang.
    }
  }

  const msg = await channel.send({
    embeds: [commissionPanel()],
    components: [categoryMenu()]
  });

  db.prepare(`
    INSERT INTO panels(guild_id,channel_id,message_id) VALUES(?,?,?)
    ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id,message_id=excluded.message_id
  `).run(guildId, channel.id, msg.id);

  return interaction.reply({
    content: `✅ Panel commission aktif di <#${channel.id}>. Panel ini akan tetap bisa dipakai setelah bot restart.`,
    ephemeral: true
  });
}

async function secureTicketCategories(guild) {
  const staffRole = guild.roles.cache.get(process.env.STAFF_ROLE_ID);

  for (const [categoryName, categoryId] of Object.entries(TICKET_CATEGORY_IDS)) {
    const category = guild.channels.cache.get(categoryId) ||
      await guild.channels.fetch(categoryId).catch(() => null);

    if (!category || category.type !== ChannelType.GuildCategory) {
      console.error(`❌ CATEGORY SECURITY: ${categoryName} bukan Category yang valid (${categoryId}).`);
      continue;
    }

    try {
      // Category ticket dibuat private: @everyone tidak dapat melihatnya.
      // Admin tetap dapat melihat karena Administrator bypass permission deny.
      await category.permissionOverwrites.edit(guild.roles.everyone, {
        ViewChannel: false
      });

      // Worker/staff dapat melihat dan mengelola seluruh ticket di category ini.
      if (staffRole) {
        await category.permissionOverwrites.edit(staffRole, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          ManageMessages: true
        });
      }

      console.log(`🔒 PRIVATE CATEGORY: ${category.name}`);
    } catch (err) {
      console.error(`❌ GAGAL MENGUNCI CATEGORY ${categoryName.toUpperCase()}:`, err.message);
    }
  }
}

client.once("ready", async () => {
  console.log(`✅ LOGIN BERHASIL: ${client.user.tag}`);
  console.log(`🆔 BOT ID / APPLICATION ID: ${client.user.id}`);

  const guildId = process.env.GUILD_ID?.trim();
  let targetGuild = null;

  try {
    targetGuild = await client.guilds.fetch(guildId);
    console.log(`✅ TARGET GUILD DITEMUKAN: ${targetGuild.name} (${targetGuild.id})`);
  } catch (err) {
    console.error(`❌ BOT TIDAK DAPAT MENGAKSES GUILD_ID=${guildId}. Pastikan ID server benar dan bot sudah bergabung.`, {
      code: err.code,
      status: err.status,
      message: err.message
    });
  }

  if (targetGuild) {
    try {
      await secureTicketCategories(targetGuild);
    } catch (err) {
      console.error("❌ GAGAL MENYIAPKAN PRIVATE CATEGORY:", err);
    }

    try {
      // Repair numbering only after the configured guild has been fetched.
      await compactActiveTickets(targetGuild.id);
    } catch (err) {
      console.error("❌ GAGAL MEMPERBAIKI NOMOR TICKET SAAT STARTUP:", err);
    }
  }

  // Register guild commands for immediate availability in the configured server.
  // Keep this independent from category/database startup so one failure cannot
  // silently prevent slash-command deployment.
  try {
    const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
    const commandNames = commands.map(command => command.name);
    console.log(`🔄 Mendaftarkan ${commands.length} slash command ke guild ${guildId}: ${commandNames.join(", ")}`);

    await rest.put(
      Routes.applicationGuildCommands(client.user.id, guildId),
      { body: commands }
    );

    console.log(`✅ SLASH COMMAND BERHASIL TERDAFTAR untuk guild ${guildId}. Total: ${commands.length}`);
    console.log("ℹ️ Command anti-link dan image-ban tersedia untuk anggota; hanya Admin/Manage Server yang dapat menjalankannya.");
  } catch (err) {
    console.error("❌ GAGAL REGISTER SLASH COMMANDS:", {
      code: err.code,
      status: err.status,
      message: err.message,
      rawError: err.rawError,
      method: err.method,
      url: err.url
    });
  }

  if (targetGuild) {
    try {
      await checkFeedbackRewardSetup(targetGuild);
    } catch (err) {
      console.error("❌ GAGAL MEMERIKSA FEEDBACK REWARD:", err);
    }
  }
});

async function cleanupCompletedTickets() {
  const cutoff = Date.now() - (24 * 60 * 60 * 1000);
  // Match the documented workflow: a completed ticket remains available for
  // feedback for 24 hours, then is archived/deleted whether or not feedback
  // was submitted. Feedback submitted earlier follows the separate 15s path.
  const rows = db.prepare(`
    SELECT t.* FROM tickets t
    WHERE t.status='completed'
      AND t.closed_at IS NOT NULL
  `).all();

  for (const t of rows) {
    if (Date.parse(t.closed_at) <= cutoff) {
      const channel = client.channels.cache.get(t.channel_id) ||
        await client.channels.fetch(t.channel_id).catch(() => null);
      if (channel) {
        await channel.delete("DZS Commission automatic cleanup after 24h").catch(() => {});
      }
      db.prepare("UPDATE tickets SET status='archived',order_id=? WHERE id=?")
        .run(archiveOrderId(t), t.id);
    }
  }

  // Recovery cleanup: feedback-submitted tickets are archived immediately, but
  // their channel must be deleted after 15s even if the process restarted.
  const feedbackCutoff = Date.now() - 15_000;
  const pendingFeedbackDeletes = db.prepare(`
    SELECT t.* FROM tickets t
    WHERE t.status='archived'
      AND t.feedback_submitted_at IS NOT NULL
  `).all();
  for (const t of pendingFeedbackDeletes) {
    if (Date.parse(t.feedback_submitted_at) > feedbackCutoff) continue;
    try {
      const channel = client.channels.cache.get(t.channel_id) ||
        await client.channels.fetch(t.channel_id).catch(() => null);
      if (channel) await channel.delete('DZS Commission feedback cleanup recovery');
      console.log(`🗑️ Recovery cleanup: ticket ${t.completed_order_id || t.order_id} diproses.`);
    } catch (err) {
      console.error(`❌ Recovery cleanup gagal untuk channel ${t.channel_id}:`, err);
    }
  }

  const guildId = rows[0]?.guild_id || process.env.GUILD_ID;
  for (const cat of Object.keys(TICKET_CATEGORY_IDS)) {
    await compactActiveTickets(guildId, cat).catch(() => {});
  }
}

async function openOrder(interaction, category, size) {
  const modal = new ModalBuilder()
    .setCustomId(`dzs_order_${category}_${size || "none"}`)
    .setTitle(`Order ${size ? (category === "animasi" ? `ANIMASI ${size.toUpperCase()} STYLE` : category === "art" ? (ART_OPTIONS[size] || size.toUpperCase()) : `SKIN ${size}`) : category.toUpperCase()}`);

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId("request")
        .setLabel("Detail request")
        .setPlaceholder("Tulis detail commission kamu...")
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1500)
    )
  );

  return interaction.showModal(modal);
}

// Serialize order allocation per guild/category. SQLite transactions alone do
// not protect COUNT(*) + 1 while the Discord channel creation awaits the API.
// The project intentionally runs as a single bot instance (see README).
const orderCreationQueues = new Map();
async function createTicket(interaction, category, size) {
  await interaction.deferReply({ ephemeral: true });
  const key = `${interaction.guildId}:${category}`;
  const previous = orderCreationQueues.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  orderCreationQueues.set(key, current);
  await previous.catch(() => {});
  try {
    return await createTicketUnlocked(interaction, category, size);
  } finally {
    release();
    if (orderCreationQueues.get(key) === current) orderCreationQueues.delete(key);
  }
}

async function createTicketUnlocked(interaction, category, size) {
  // Customer boleh membuat beberapa ticket/order sekaligus.

  const description = interaction.fields.getTextInputValue("request");
  const guild = interaction.guild;
  const staffRole = guild.roles.cache.get(process.env.STAFF_ROLE_ID);

  // ORDER berisi panel/create-ticket. Ticket aktual masuk ke Category
  // sesuai jenis commission. Validasi dilakukan sebelum nomor order
  // dialokasikan agar konfigurasi yang salah tidak membakar nomor order.
  const ticketCategoryId = TICKET_CATEGORY_IDS[category];
  const ticketCategory = guild.channels.cache.get(ticketCategoryId) ||
    await guild.channels.fetch(ticketCategoryId).catch(() => null);
  if (!ticketCategory || ticketCategory.type !== ChannelType.GuildCategory || ticketCategory.guildId !== guild.id) {
    return interaction.editReply({
      content: `❌ Category ticket untuk **${category.toUpperCase()}** belum benar. Set **TICKET_${category.toUpperCase()}_CATEGORY_ID** ke ID Category yang sesuai.`,
      ephemeral: true
    });
  }

  const seq = nextNumber(interaction.guildId, category);
  const oid = orderId(seq);

  const channel = await guild.channels.create({
    name: `ticket-${oid.toLowerCase()}`,
    type: ChannelType.GuildText,
    parent: ticketCategory.id,
    topic: `${oid} | ${categoryLabel({ category, size })} | ${interaction.user.tag}`,
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel]
      },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels
        ]
      },
      {
        id: interaction.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles
        ]
      },
      ...(staffRole ? [{
        id: staffRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages
        ]
      }] : [])
    ]
  });

  try {
    db.prepare(`
      INSERT INTO tickets(
        guild_id,user_id,channel_id,seq,order_id,category,size,
        description,status,created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?)
    `).run(
      guild.id, interaction.user.id, channel.id, seq, oid,
      category, size, description, "open", now()
    );
  } catch (err) {
    await channel.delete("Failed to save DZS commission ticket").catch(() => {});
    throw err;
  }

  const t = ticketByChannel(channel.id);

  await channel.send({
    content: `<@${interaction.user.id}> ${staffRole ? `<@&${staffRole.id}>` : ""}`,
    embeds: [
      new EmbedBuilder()
        .setTitle("📌 Ticket Berhasil Dibuat")
        .setDescription(
          "Selagi menunggu Worker menjawab Tiket, **bisa kirim referensinya dulu yah** 😊\n\n" +
          "Kirim gambar, video, link, atau referensi lain yang diperlukan untuk commission kamu."
        )
        .setFooter({ text: "DZS Commission System" })
    ]
  });

  await channel.send({
    embeds: [ticketEmbed(t)],
    components: ticketControls()
  });

  // Semua notifikasi detail pembuatan order dirapikan ke LOG channel saja.
  const log = guild.channels.cache.get(process.env.LOG_CHANNEL_ID);
  if (log && log.isTextBased()) {
    const logEmbed = new EmbedBuilder()
      .setTitle("🎫 ORDER BARU")
      .setDescription(
        `🧾 **Order:** ${oid}\n` +
        `👤 **Customer:** <@${interaction.user.id}>\n` +
        `🛒 **Commission:** ${categoryLabel(t)}\n` +
        `📌 **Status:** 🟢 Open\n` +
        `🎫 **Ticket:** <#${channel.id}>`
      )
      .setFooter({ text: "DZS Commission System • Ticket Created" })
      .setTimestamp();

    await log.send({ embeds: [logEmbed] }).catch(() => {});
  }

  // Setelah order Skin dibuat, refresh panel Skin agar dropdown kembali
  // ke placeholder dan siap dipakai untuk order berikutnya.
  if (category === "skin" || category === "animasi" || category === "art") {
    const panel = db.prepare(
      "SELECT * FROM item_panels WHERE guild_id=? AND category=?"
    ).get(guild.id, category);

    if (panel) {
      try {
        const panelChannel = guild.channels.cache.get(panel.channel_id) ||
          await guild.channels.fetch(panel.channel_id);
        if (panelChannel && panelChannel.isTextBased()) {
          const panelMessage = await panelChannel.messages.fetch(panel.message_id);
          await panelMessage.edit({
            embeds: [itemPanel(category)],
            components: itemPanelComponents(category)
          });
        }
      } catch (err) {
        console.error(`❌ GAGAL RESET PANEL ${category.toUpperCase()}:`, err.message);
      }
    }
  }

  // Discord tetap membutuhkan response untuk modal submit, tetapi detail
  // pembuatan ticket tidak dikirim sebagai notifikasi tambahan.
  return interaction.editReply({
    content: "✅ Order berhasil diproses. Ticket sudah disiapkan. Kamu tetap bisa membuat order/ticket lainnya.",
    ephemeral: true
  });
}

function categoryLabel(x) {
  if (x.category === "art" && x.size) return `ART — ${ART_OPTIONS[x.size] || x.size.toUpperCase()}`;
  return x.size ? `${x.category.toUpperCase()} ${x.size}` : x.category.toUpperCase();
}

async function claimTicket(interaction) {
  const t = ticketByChannel(interaction.channelId);
  if (!t) {
    return interaction.reply({ content: "❌ Ini bukan channel ticket.", ephemeral: true });
  }

  if (t.status === "completed") {
    return interaction.reply({ content: "❌ Ticket ini sudah selesai.", ephemeral: true });
  }

  // Satu ticket hanya boleh dimiliki satu Worker.
  if (t.worker_id && t.worker_id !== interaction.user.id) {
    return interaction.reply({
      content: `❌ Ticket **${t.order_id}** sudah di-claim oleh <@${t.worker_id}>.`,
      ephemeral: true
    });
  }

  if (t.worker_id === interaction.user.id) {
    return interaction.reply({
      content: `ℹ️ Ticket **${t.order_id}** sudah kamu claim.`,
      ephemeral: true
    });
  }

  // Atomic claim: prevents two staff members from claiming the same ticket
  // when their interactions arrive at nearly the same time.
  const claimed = db.prepare(
    "UPDATE tickets SET worker_id=?, status='progress' WHERE channel_id=? AND worker_id IS NULL AND status IN ('open','waiting')"
  ).run(interaction.user.id, interaction.channelId);

  if (!claimed.changes) {
    const latest = ticketByChannel(interaction.channelId);
    return interaction.reply({
      content: latest?.worker_id
        ? `❌ Ticket **${latest.order_id}** sudah di-claim oleh <@${latest.worker_id}>.`
        : `❌ Ticket **${latest?.order_id || "ini"}** tidak dapat di-claim pada status saat ini.`,
      ephemeral: true
    });
  }

  await interaction.channel.send({
    embeds: [ticketEmbed(ticketByChannel(interaction.channelId))]
  });

  return interaction.reply({
    content: `✅ Ticket **${t.order_id}** berhasil di-claim oleh <@${interaction.user.id}> dan otomatis masuk **Progress**.`,
    ephemeral: true
  });
}

async function unclaimTicket(interaction, orderInput) {
  const raw = String(orderInput || "").trim();
  const normalized = raw.toUpperCase().replace(/^TICKET[-_ ]?/, "").trim();
  const oid = normalized.startsWith("DZS-") ? normalized : normalized;

  // Because every commission category has its own DZS-0001, DZS-0002, ...
  // the safest lookup is the current ticket channel. If /cabut is run outside
  // a ticket and the same number exists in multiple categories, ask the staff
  // member to run it inside the intended ticket instead of touching the wrong one.
  const current = ticketByChannel(interaction.channelId);
  let t = current && current.order_id === oid ? current : null;
  if (!t) {
    const matches = db.prepare(`
      SELECT * FROM tickets
      WHERE guild_id=? AND order_id=? AND status IN ('open','progress','waiting')
      ORDER BY id DESC
    `).all(interaction.guildId, oid);
    if (matches.length === 1) t = matches[0];
    else if (matches.length > 1) {
      return interaction.reply({
        content: `❌ **${oid}** digunakan oleh beberapa commission. Jalankan **/cabut** di dalam ticket yang ingin dilepas claim-nya.`,
        ephemeral: true
      });
    }
  }

  if (!t) {
    return interaction.reply({
      content: `❌ Ticket **${raw}** tidak ditemukan.`,
      ephemeral: true
    });
  }

  if (t.status === "completed" || t.status === "archived") {
    return interaction.reply({
      content: `❌ Ticket **${t.order_id}** sudah selesai/diarsipkan.`,
      ephemeral: true
    });
  }

  if (!t.worker_id) {
    return interaction.reply({
      content: `ℹ️ Ticket **${t.order_id}** saat ini belum di-claim Worker.`,
      ephemeral: true
    });
  }

  // Hanya Worker yang sedang claim atau Admin yang boleh melepas claim.
  const isAdmin = interaction.member.permissions.has(PermissionFlagsBits.Administrator);
  if (t.worker_id !== interaction.user.id && !isAdmin) {
    return interaction.reply({
      content: `❌ Ticket **${t.order_id}** sedang di-claim oleh <@${t.worker_id}>. Hanya Worker tersebut atau Admin yang dapat melepas claim.`,
      ephemeral: true
    });
  }

  const oldWorker = t.worker_id;
  const released = db.prepare(
    "UPDATE tickets SET worker_id=NULL,status='open' WHERE channel_id=? AND worker_id=? AND status IN ('open','progress','waiting')"
  ).run(t.channel_id, oldWorker);

  if (!released.changes) {
    return interaction.reply({
      content: `❌ Claim ticket **${t.order_id}** gagal dilepas karena status ticket sudah berubah.`,
      ephemeral: true
    });
  }

  const updated = ticketByChannel(t.channel_id);

  const channel = interaction.guild.channels.cache.get(t.channel_id) ||
    await interaction.guild.channels.fetch(t.channel_id).catch(() => null);

  if (channel && channel.isTextBased()) {
    await channel.send({
      embeds: [
        new EmbedBuilder()
          .setTitle(`🔓 ${updated.order_id} — Claim Dilepas`)
          .setDescription(
            `Worker <@${oldWorker}> telah melepas claim ticket ini.\n` +
            `Ticket kembali ke status **🟢 Open** dan dapat di-claim Worker lain.`
          )
          .setFooter({ text: "DZS Commission System" })
          .setTimestamp()
      ]
    }).catch(() => {});
  }

  return interaction.reply({
    content: `✅ Claim **${updated.order_id}** berhasil dilepas. Ticket kembali **Open** dan bisa di-claim Worker lain.`,
    ephemeral: true
  });
}

async function setStatus(interaction, status) {
  const t = ticketByChannel(interaction.channelId);
  if (!t) {
    return interaction.reply({ content: "❌ Ini bukan channel ticket.", ephemeral: true });
  }

  if (status === "completed") {
    return completeTicket(interaction);
  }

  if (t.status === "completed" || t.status === "archived") {
    return interaction.reply({
      content: `❌ Ticket **${t.completed_order_id || t.order_id}** sudah Completed/ditutup dan tidak bisa diubah lagi.`,
      ephemeral: true
    });
  }

  db.prepare("UPDATE tickets SET status=? WHERE channel_id=?")
    .run(status, interaction.channelId);

  await interaction.channel.send({
    embeds: [ticketEmbed(ticketByChannel(interaction.channelId))]
  });

  return interaction.reply({
    content: `✅ ${t.order_id} → **${status}**`,
    ephemeral: true
  });
}

async function completeTicket(interaction) {
  const t = ticketByChannel(interaction.channelId);
  if (!t) {
    return interaction.reply({ content: "❌ Ini bukan channel ticket.", ephemeral: true });
  }

  if (t.status === "completed" || t.status === "archived") {
    return interaction.reply({
      content: `❌ **${t.completed_order_id || t.order_id}** sudah Completed/ditutup. Feedback hanya bisa diproses melalui tombol rating.`,
      ephemeral: true
    });
  }

  if (t.status === "completed" || t.status === "archived") {
    return interaction.reply({
      content: `❌ **${t.completed_order_id || t.order_id}** sudah Completed/ditutup.`,
      ephemeral: true
    });
  }

  if (!t.worker_id) {
    return interaction.reply({
      content: "❌ Worker wajib **Claim** ticket terlebih dahulu sebelum menekan Completed.",
      ephemeral: true
    });
  }

  if (t.worker_id !== interaction.user.id &&
      !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({
      content: `❌ Hanya Worker yang melakukan Claim (<@${t.worker_id}>) atau Admin yang dapat menekan Completed.`,
      ephemeral: true
    });
  }

  const completedOrderId = t.order_id;
  db.prepare(
    "UPDATE tickets SET status='completed',closed_at=?,completed_order_id=?,order_id=? WHERE channel_id=?"
  ).run(now(), completedOrderId, archiveOrderId(t), interaction.channelId);

  // Move the completed channel out of the active naming scheme, then compact
  // the remaining active tickets immediately. The completed ticket keeps its
  // original number in completed_order_id for feedback/history.
  await interaction.channel.setName(`completed-${completedOrderId.toLowerCase()}`).catch(() => {});
  await compactActiveTickets(interaction.guildId, t.category);
  const updated = ticketByChannel(interaction.channelId);

  await interaction.channel.send({
    embeds: [
      new EmbedBuilder()
        .setTitle(`✅ ${completedOrderId} — Commission Completed`)
        .setDescription(
          "Terima kasih sudah order! 💜\n\n" +
          "Customer, silakan berikan feedback untuk Worker:"
        )
    ],
    components: [ratingButtons(updated.id)]
  });

  return interaction.reply({
    content: `✅ ${completedOrderId} berhasil ditandai **Completed**. Customer sekarang bisa memberikan feedback.`,
    ephemeral: true
  });
}

async function closeTicket(interaction) {
  const t = ticketByChannel(interaction.channelId);
  if (!t) {
    return interaction.reply({ content: "❌ Ini bukan channel ticket.", ephemeral: true });
  }

  if (t.status === "completed") {
    return interaction.reply({
      content: `❌ **${t.completed_order_id || t.order_id}** sudah Completed. Customer harus menyelesaikan feedback melalui tombol rating.`,
      ephemeral: true
    });
  }

  if (t.status === "archived") {
    return interaction.reply({
      content: "❌ Ticket ini sudah ditutup.",
      ephemeral: true
    });
  }

  if (t.worker_id && t.worker_id !== interaction.user.id &&
      !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({
      content: `❌ Hanya Worker yang melakukan Claim (<@${t.worker_id}>) atau Admin yang dapat menutup ticket.`,
      ephemeral: true
    });
  }

  // Close Ticket berbeda dari Completed: tidak memicu feedback.
  db.prepare(
    "UPDATE tickets SET status='archived',closed_at=?,order_id=? WHERE channel_id=?"
  ).run(now(), archiveOrderId(t), interaction.channelId);

  await compactActiveTickets(interaction.guildId, t.category);

  await interaction.reply({
    content: `🔒 **${t.order_id}** ditutup tanpa feedback. Channel akan dihapus dalam **5 detik**.`,
    ephemeral: true
  });

  setTimeout(() => {
    interaction.channel.delete("DZS Commission ticket closed manually").catch(() => {});
  }, 5000);
}

function qrisConfig(category) {
  const key = `QRIS_${category.toUpperCase()}_URL`;
  return {
    key,
    url: process.env[key]?.trim(),
    labels: {
      skin: "🧑‍🎨 QRIS SKIN",
      animasi: "🎞️ QRIS ANIMASI",
      render: "🖼️ QRIS RENDER",
      logo: "🎨 QRIS LOGO",
      art: "🎨 QRIS ART"
    }
  };
}

async function showQris(interaction, category) {
  const valid = ["skin", "animasi", "render", "logo", "art"];
  if (!valid.includes(category)) {
    return interaction.reply({ content: "❌ Jenis commission tidak valid.", ephemeral: true });
  }

  const cfg = qrisConfig(category);
  if (!cfg.url) {
    return interaction.reply({
      content: `❌ QRIS **${category.toUpperCase()}** belum dikonfigurasi. Tambahkan Railway Variable **${cfg.key}** dengan URL gambar QRIS ${category.toUpperCase()}.`,
      ephemeral: true
    });
  }

  const embed = new EmbedBuilder()
    .setTitle(cfg.labels[category])
    .setDescription(
      `Silakan scan QRIS di bawah untuk pembayaran **${category.toUpperCase()}**.\n\n` +
      `⚠️ Pastikan nominal dan nama penerima sudah sesuai sebelum melakukan pembayaran.`
    )
    .setImage(cfg.url)
    .setFooter({ text: `DZS Commission System • QRIS ${category.toUpperCase()}` })
    .setTimestamp();

  return interaction.reply({ embeds: [embed] });
}

async function getWorkerProfile(guild, workerId) {
  if (!workerId) return null;
  try {
    const member = await guild.members.fetch(workerId);
    return {
      name: member.displayName || member.user.username,
      tag: member.user.tag,
      avatar: member.displayAvatarURL({ extension: "png", size: 256 })
    };
  } catch (_) {
    return {
      name: `<@${workerId}>`,
      tag: "Worker",
      avatar: null
    };
  }
}

// ===== V8.15 FEEDBACK REWARD ROLE START =====
// Customer yang sudah mengirim feedback sebanyak FEEDBACK_REWARD_THRESHOLD kali
// (total semua jenis commission) otomatis mendapat role FEEDBACK_REWARD_ROLE_ID.
// Fitur ini OFF bila FEEDBACK_REWARD_ROLE_ID kosong. Role bersifat permanen:
// bot tidak pernah mencabutnya.
const FEEDBACK_REWARD_ROLE_ID = (process.env.FEEDBACK_REWARD_ROLE_ID || "").trim();
const FEEDBACK_REWARD_THRESHOLD = (() => {
  const raw = (process.env.FEEDBACK_REWARD_THRESHOLD || "8").trim();
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1) return n;
  console.warn(`⚠️ FEEDBACK_REWARD_THRESHOLD "${raw}" tidak valid, memakai default 8.`);
  return 8;
})();

function countUserFeedback(guildId, userId) {
  return db.prepare("SELECT COUNT(*) AS n FROM reviews WHERE guild_id=? AND user_id=?")
    .get(guildId, userId).n;
}

async function resolveFeedbackRewardRole(guild) {
  return guild.roles.cache.get(FEEDBACK_REWARD_ROLE_ID) ||
    await guild.roles.fetch(FEEDBACK_REWARD_ROLE_ID).catch(() => null);
}

// Dipanggil SETELAH feedback tersimpan. Tidak pernah throw: kegagalan memberi role
// tidak boleh menggagalkan feedback/ticket. Hasil:
// { enabled, count, threshold, granted, alreadyHad, error }
async function grantFeedbackReward(guild, userId, member = null) {
  const result = {
    enabled: Boolean(FEEDBACK_REWARD_ROLE_ID),
    count: 0,
    threshold: FEEDBACK_REWARD_THRESHOLD,
    granted: false,
    alreadyHad: false,
    error: null
  };
  if (!result.enabled) return result;

  try {
    result.count = countUserFeedback(guild.id, userId);
    if (result.count < FEEDBACK_REWARD_THRESHOLD) return result;

    const role = await resolveFeedbackRewardRole(guild);
    if (!role) throw new Error(`Role reward (${FEEDBACK_REWARD_ROLE_ID}) tidak ditemukan di server.`);

    const target = member || await guild.members.fetch(userId).catch(() => null);
    if (!target) throw new Error("Member tidak ditemukan (kemungkinan sudah keluar dari server).");

    if (target.roles.cache.has(role.id)) {
      result.alreadyHad = true;
      return result;
    }

    if (guild.members.me && !role.editable) {
      throw new Error(
        `Bot tidak bisa memberi role "${role.name}". Pastikan bot punya permission Manage Roles ` +
        "dan role bot berada DI ATAS role reward (Server Settings → Roles)."
      );
    }

    await target.roles.add(role, `DZS feedback reward: ${result.count} feedback`);
    result.granted = true;
  } catch (err) {
    result.error = err?.message || String(err);
    console.error("❌ FEEDBACK REWARD ERROR:", err);
  }
  return result;
}

// Tambahan teks untuk balasan ephemeral ke customer.
function feedbackRewardReplyNote(reward) {
  if (!reward?.enabled || reward.error) return "";
  if (reward.granted) {
    return `\n\n🎁 Selamat! Kamu sudah mengirim **${reward.count}** feedback dan mendapatkan role <@&${FEEDBACK_REWARD_ROLE_ID}>!`;
  }
  if (!reward.alreadyHad && reward.count < reward.threshold) {
    return `\n\n🎯 Progress reward feedback: **${reward.count}/${reward.threshold}**`;
  }
  return "";
}

// Pesan untuk LOG channel (null bila tidak ada yang perlu dilaporkan).
function feedbackRewardLogMessage(userId, reward) {
  if (!reward?.enabled) return null;
  if (reward.granted) {
    return `🎁 <@${userId}> mencapai **${reward.count}** feedback dan otomatis mendapat role <@&${FEEDBACK_REWARD_ROLE_ID}>.`;
  }
  if (reward.error) {
    return `⚠️ Gagal memberi role reward ke <@${userId}> (${reward.count} feedback). ${reward.error}`;
  }
  return null;
}

// Cek konfigurasi saat bot start supaya salah setting langsung terlihat di log.
async function checkFeedbackRewardSetup(guild) {
  if (!FEEDBACK_REWARD_ROLE_ID) {
    console.log("ℹ️ FEEDBACK REWARD: OFF (FEEDBACK_REWARD_ROLE_ID belum diisi).");
    return;
  }
  const role = await resolveFeedbackRewardRole(guild);
  if (!role) {
    console.error(`❌ FEEDBACK REWARD: role ${FEEDBACK_REWARD_ROLE_ID} tidak ditemukan di server.`);
    return;
  }
  if (guild.members.me && !role.editable) {
    console.error(
      `❌ FEEDBACK REWARD: bot tidak bisa memberi role "${role.name}". ` +
      "Beri bot permission Manage Roles dan letakkan role bot DI ATAS role reward."
    );
    return;
  }
  console.log(`🎁 FEEDBACK REWARD: ON — ${FEEDBACK_REWARD_THRESHOLD} feedback → role "${role.name}".`);
}
// ===== V8.15 FEEDBACK REWARD ROLE END =====

setTimeout(() => cleanupCompletedTickets().catch(err => console.error("❌ CLEANUP ERROR:", err)), 5000);
setInterval(() => cleanupCompletedTickets().catch(err => console.error("❌ CLEANUP ERROR:", err)), 10 * 60 * 1000);

// Anti-Link per channel. Only channels explicitly enabled in SQLite are protected.
// The domain expression requires a plausible public suffix, so ordinary punctuation
// and numbered lists such as "1.ipul" are not treated as links.
const LINK_PATTERN = /(?:\bhttps?:\/\/[^\s<>]+|\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>]*)?|\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|edu|gov|mil|int|io|gg|me|co|id|uk|us|app|dev|info|biz|xyz|site|online|store|shop|tech|cloud|tv|ly|gg|my|sg|jp|de|fr|au|ca|in|ru|br|ai|art|design|pro|live|link|click|top|space|fun|website|blog|club|social|agency|game|games|email|world|today|page|one|xyz|icu|vip|work|services|digital|network|systems|solutions|studio|press|wiki|mobi|name|travel|cat|museum|aero|asia|tel|jobs|post|dev|app)(?:\b(?::\d{2,5})?(?:\/[^\s<>]*)?))/i;

client.on("messageCreate", async message => {
  try {
    if (!message.guild || message.author.bot || !message.channel?.isTextBased()) return;
    const protectedChannel = db.prepare(
      "SELECT 1 FROM anti_link_channels WHERE guild_id=? AND channel_id=?"
    ).get(message.guild.id, message.channel.id);
    if (!protectedChannel || !LINK_PATTERN.test(message.content || "")) return;
    await message.delete();
    await message.channel.send({
      content: `🚫 <@${message.author.id}>, link tidak diizinkan di channel ini.`
    }).then(notice => setTimeout(() => notice.delete().catch(() => {}), 5000)).catch(() => {});
  } catch (err) {
    // Missing Manage Messages permission or an unavailable message is logged,
    // without interrupting the commission workflow.
    console.error("❌ ANTI-LINK ERROR:", err.message || err);
  }
});

// ===== V8.16 IMAGE BAN START =====
// Image Ban bekerja seperti Anti-Link, tetapi targetnya bisa berupa CATEGORY (berlaku untuk
// semua channel di dalamnya) maupun CHANNEL tertentu. Hanya target yang diaktifkan secara
// eksplisit di SQLite (image_ban_targets) yang diperiksa; tempat lain tetap boleh kirim gambar.
// "Gambar" = attachment bertipe image/* (termasuk GIF) dan link gambar/GIF yang tampil sebagai
// embed gambar. Link embed baru muncul beberapa saat setelah pesan dikirim, jadi pengecekan
// juga dijalankan pada messageUpdate.
const IMAGE_EXTENSION_PATTERN = /\.(?:png|apng|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif|svg|ico)$/i;
const TICKET_CATEGORY_ID_SET = new Set(Object.values(TICKET_CATEGORY_IDS));

function isImageAttachment(attachment) {
  const type = String(attachment?.contentType || "").toLowerCase();
  if (type) return type.startsWith("image/");
  // contentType kosong pada sebagian file lama: fallback ke ekstensi nama file.
  return IMAGE_EXTENSION_PATTERN.test(String(attachment?.name || ""));
}

function isImageEmbed(embed) {
  const type = String(embed?.data?.type ?? embed?.type ?? "").toLowerCase();
  return type === "image" || type === "gifv";
}

function messageHasImage(message) {
  const sources = [message];
  // Pesan hasil forward menyimpan attachment/embed aslinya di messageSnapshots (discord.js >= 14.17).
  if (message.messageSnapshots?.size) sources.push(...message.messageSnapshots.values());
  return sources.some(source =>
    Boolean(source.attachments?.some(isImageAttachment)) ||
    Boolean(source.embeds?.some(isImageEmbed))
  );
}

// Channel biasa  : [channel, category]
// Thread/forum   : [thread, channel induk, category channel induk]
// Jadi thread yang dibuat di channel terlarang tidak bisa dipakai untuk menghindari larangan.
function imageBanTargetIds(channel) {
  return [channel?.id, channel?.parentId, channel?.parent?.parentId].filter(Boolean);
}

function isImageBanned(guildId, channel) {
  const ids = imageBanTargetIds(channel);
  if (!ids.length) return false;
  const row = db.prepare(
    `SELECT 1 FROM image_ban_targets WHERE guild_id=? AND target_id IN (${ids.map(() => "?").join(",")})`
  ).get(guildId, ...ids);
  return Boolean(row);
}

async function enforceImageBan(message) {
  if (!message?.guild || !message.author || message.author.bot || !message.channel?.isTextBased()) return;
  // Cek di memori dulu; database hanya dibuka bila pesan memang berisi gambar.
  if (!messageHasImage(message)) return;
  if (!isImageBanned(message.guild.id, message.channel)) return;
  await message.delete();
  await message.channel.send({
    content: `🚫 <@${message.author.id}>, gambar tidak diizinkan di channel ini.`
  }).then(notice => setTimeout(() => notice.delete().catch(() => {}), 5000)).catch(() => {});
}

function logImageBanError(err) {
  // 10008 = Unknown Message: pesan sudah terhapus (mis. oleh Anti-Link atau moderator).
  if (err?.code === 10008) return;
  // Missing Manage Messages permission atau pesan yang tidak tersedia dicatat di log,
  // tanpa mengganggu workflow commission.
  console.error("❌ IMAGE-BAN ERROR:", err?.message || err);
}

client.on("messageCreate", message => {
  enforceImageBan(message).catch(logImageBanError);
});

// Embed gambar/GIF dari link baru terpasang beberapa saat setelah pesan dibuat.
client.on("messageUpdate", (_oldMessage, updatedMessage) => {
  enforceImageBan(updatedMessage).catch(logImageBanError);
});

// Hapus pengaturan otomatis bila channel/category dihapus, supaya tidak ada entri "hantu"
// yang tidak bisa dipilih lagi di /image-ban disable.
client.on("channelDelete", channel => {
  try {
    db.prepare("DELETE FROM image_ban_targets WHERE target_id=?").run(channel.id);
  } catch (err) {
    console.error("❌ IMAGE-BAN CLEANUP ERROR:", err?.message || err);
  }
});
// ===== V8.16 IMAGE BAN END =====

client.on("interactionCreate", async interaction => {
  try {
    // Commission workflow hanya berjalan di server Discord.
    if (!interaction.guildId || !interaction.guild) {
      if (interaction.isRepliable()) {
        return interaction.reply({
          content: "❌ Command/fitur ini hanya tersedia di server Discord.",
          ephemeral: true
        }).catch(() => {});
      }
      return;
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "anti-link") {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) &&
            !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
          return interaction.reply({ content: "❌ Hanya Admin / pengelola server yang dapat mengatur Anti-Link.", ephemeral: true });
        }
        const action = interaction.options.getSubcommand();
        if (action === "list") {
          const rows = db.prepare("SELECT channel_id, enabled_at FROM anti_link_channels WHERE guild_id=? ORDER BY enabled_at ASC").all(interaction.guildId);
          const body = rows.length ? rows.map((row, i) => `${i + 1}. <#${row.channel_id}> — **ON**`).join("\n") : "Belum ada channel yang dilindungi Anti-Link.";
          return interaction.reply({ content: `🛡️ **DAFTAR ANTI-LINK**\n${body}\n\nChannel yang tidak tercantum berstatus **OFF**.`, ephemeral: true });
        }
        const channel = interaction.options.getChannel("channel", true);
        if (action === "enable") {
          db.prepare("INSERT INTO anti_link_channels(guild_id, channel_id, enabled_at) VALUES(?,?,?) ON CONFLICT(guild_id,channel_id) DO UPDATE SET enabled_at=excluded.enabled_at")
            .run(interaction.guildId, channel.id, now());
          return interaction.reply({ content: `✅ Anti-Link **AKTIF** di ${channel}. Pesan yang mengandung link akan otomatis dihapus.`, ephemeral: true });
        }
        if (action === "disable") {
          const result = db.prepare("DELETE FROM anti_link_channels WHERE guild_id=? AND channel_id=?").run(interaction.guildId, channel.id);
          return interaction.reply({ content: result.changes ? `✅ Anti-Link **DINONAKTIFKAN** di ${channel}. Anggota sekarang dapat mengirim link.` : `ℹ️ Anti-Link memang sudah **OFF** di ${channel}.`, ephemeral: true });
        }
      }
      if (interaction.commandName === "image-ban") {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) &&
            !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
          return interaction.reply({ content: "❌ Hanya Admin / pengelola server yang dapat mengatur Image Ban.", ephemeral: true });
        }
        const action = interaction.options.getSubcommand();
        if (action === "list") {
          const rows = db.prepare("SELECT target_id, target_type FROM image_ban_targets WHERE guild_id=? ORDER BY enabled_at ASC").all(interaction.guildId);
          const lines = type => {
            const items = rows.filter(row => row.target_type === type);
            return items.length ? items.map((row, i) => `${i + 1}. <#${row.target_id}> — **ON**`).join("\n") : "Belum ada.";
          };
          return interaction.reply({
            content: `🖼️ **DAFTAR IMAGE BAN**\n\n📁 **Category** (berlaku untuk semua channel di dalamnya)\n${lines("category")}\n\n💬 **Channel**\n${lines("channel")}\n\nYang tidak tercantum berstatus **OFF**.`,
            ephemeral: true
          });
        }
        const target = interaction.options.getChannel("target", true);
        const isCategory = target.type === ChannelType.GuildCategory;
        if (action === "enable") {
          db.prepare("INSERT INTO image_ban_targets(guild_id, target_id, target_type, enabled_at) VALUES(?,?,?,?) ON CONFLICT(guild_id,target_id) DO UPDATE SET target_type=excluded.target_type, enabled_at=excluded.enabled_at")
            .run(interaction.guildId, target.id, isCategory ? "category" : "channel", now());
          // Customer mengirim gambar referensi di ticket, jadi area ticket sebaiknya jangan dilarang.
          const ticketArea = TICKET_CATEGORY_ID_SET.has(isCategory ? target.id : target.parentId);
          return interaction.reply({
            content: `✅ Image Ban **AKTIF** di ${isCategory ? `category ${target} beserta semua channel di dalamnya` : target}. Pesan yang berisi gambar akan otomatis dihapus.` +
              (ticketArea ? "\n\n⚠️ Ini area ticket commission. Customer mengirim gambar referensi di sini, jadi gambarnya ikut terhapus. Sebaiknya nonaktifkan lagi dengan `/image-ban disable`." : ""),
            ephemeral: true
          });
        }
        if (action === "disable") {
          const result = db.prepare("DELETE FROM image_ban_targets WHERE guild_id=? AND target_id=?").run(interaction.guildId, target.id);
          if (result.changes) {
            return interaction.reply({ content: `✅ Image Ban **DINONAKTIFKAN** di ${isCategory ? `category ${target}` : target}. Anggota sekarang dapat mengirim gambar.`, ephemeral: true });
          }
          // Channel tanpa pengaturan sendiri tetap bisa terkena larangan lewat category-nya.
          const bannedByCategory = !isCategory && target.parentId &&
            db.prepare("SELECT 1 FROM image_ban_targets WHERE guild_id=? AND target_id=?").get(interaction.guildId, target.parentId);
          return interaction.reply({
            content: bannedByCategory
              ? `ℹ️ ${target} tidak punya pengaturan Image Ban sendiri, tetapi masih terkena larangan dari category <#${target.parentId}>. Nonaktifkan category tersebut untuk mengizinkan gambar.`
              : `ℹ️ Image Ban memang sudah **OFF** di ${isCategory ? `category ${target}` : target}.`,
            ephemeral: true
          });
        }
      }
      const staffCommands = [
        "setup-commission",
        "setup-feedback",
        "claim-ticket",
        "cabut",
        "order-status",
        "close-ticket"
      ];

      if (staffCommands.includes(interaction.commandName) && !isStaff(interaction.member)) {
        return interaction.reply({
          content: "❌ Command ini khusus Admin / Commission Staff.",
          ephemeral: true
        });
      }

      if (interaction.commandName === "setup-commission") {
        const item = interaction.options.getSubcommand();
        return saveOrUpdateItemPanel(interaction, item);
      }

      if (interaction.commandName === "qris") {
        return showQris(interaction, interaction.options.getSubcommand());
      }

      if (interaction.commandName === "setup-feedback") {
        // Feedback panel SELALU dipasang di channel TESTIMONI, bukan di channel ticket/order.
        const feedbackChannel =
          interaction.guild.channels.cache.get(TESTIMONI_CHANNEL_ID) ||
          await interaction.guild.channels.fetch(TESTIMONI_CHANNEL_ID).catch(() => null);

        if (!feedbackChannel || !feedbackChannel.isTextBased() || feedbackChannel.guildId !== interaction.guildId) {
          return interaction.reply({
            content: "❌ TESTIMONI_CHANNEL_ID salah atau channel tidak dapat diakses bot.",
            ephemeral: true
          });
        }

        const message = await feedbackChannel.send({
          embeds: [
            new EmbedBuilder()
              .setTitle("💜 DZS FEEDBACK")
              .setDescription(
                "Setelah order selesai, customer memilih rating 1–5.\n\n" +
                "Post feedback otomatis menampilkan:\n" +
                "👤 **Worker**\n" +
                "📋 **Reviewer**\n" +
                "⭐ **Rating**\n" +
                "💬 **Review/Ulasan**"
              )
              .setFooter({ text: "DZS Commission System • TESTIMONI" })
          ]
        });

        return interaction.reply({
          content: `✅ Panel feedback dipasang di <#${feedbackChannel.id}>.\n📌 Panel Create Ticket berada di Category ORDER. Ticket aktual masuk ke Category sesuai jenis commission.`,
          ephemeral: true
        });
      }

      if (interaction.commandName === "claim-ticket") return claimTicket(interaction);

      if (interaction.commandName === "cabut") {
        return unclaimTicket(
          interaction,
          interaction.options.getString("ticket")
        );
      }

      if (interaction.commandName === "order-status") {
        return setStatus(
          interaction,
          interaction.options.getString("status")
        );
      }

      if (interaction.commandName === "close-ticket") return closeTicket(interaction);

      if (interaction.commandName === "stats") {
        const r = db.prepare(
          "SELECT COUNT(*) total, AVG(rating) avg FROM reviews WHERE guild_id=?"
        ).get(interaction.guildId);

        return interaction.reply({
          embeds: [
            new EmbedBuilder()
              .setTitle("📊 DZS Feedback Stats")
              .setDescription(
                `Total feedback: **${r.total}**\n` +
                `Rata-rata: **${r.avg ? Number(r.avg).toFixed(2) : "0.00"} ⭐**`
              )
          ]
        });
      }

      if (interaction.commandName === "myfeedback") {
        const rows = db.prepare(
          "SELECT order_id,category,rating,comment FROM reviews " +
          "WHERE guild_id=? AND user_id=? ORDER BY id DESC LIMIT 10"
        ).all(interaction.guildId, interaction.user.id);

        return interaction.reply({
          content: rows.length
            ? rows.map(x =>
                `**${x.order_id}** — ${x.category} — ${x.rating} ⭐\n${x.comment}`
              ).join("\n\n")
            : "Belum ada feedback.",
          ephemeral: true
        });
      }
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === "dzs_skin_size_select") {
        return openOrder(interaction, "skin", interaction.values[0]);
      }

      if (interaction.customId === "dzs_animation_style_select") {
        return openOrder(interaction, "animasi", interaction.values[0]);
      }

      if (interaction.customId === "dzs_art_type_select" ||
          interaction.customId === "dzs_art_half_select" ||
          interaction.customId === "dzs_art_full_select") {
        return openOrder(interaction, "art", interaction.values[0]);
      }

      if (interaction.customId === "dzs_category") {
        const category = interaction.values[0];

        if (category === "skin") {
          return interaction.reply({
            content: "🧑‍🎨 Pilih ukuran skin:",
            components: [sizeMenu()],
            ephemeral: true
          });
        }

        if (category === "animasi") {
          return interaction.reply({
            content: "🎞️ Pilih kasta animasi yang kamu inginkan:",
            components: [animationStyleSelectMenu()],
            ephemeral: true
          });
        }

        if (category === "art") {
          return interaction.reply({
            content: "🎨 Pilih jenis Art yang kamu inginkan:",
            components: artTypeSelectMenus(),
            ephemeral: true
          });
        }

        return openOrder(interaction, category, null);
      }

      if (interaction.customId === "dzs_size") {
        return openOrder(interaction, "skin", interaction.values[0]);
      }
    }

    if (interaction.isButton()) {
      if (interaction.customId.startsWith("dzs_open_")) {
        const category = interaction.customId.replace("dzs_open_", "");
        if (!["skin", "render", "logo", "animasi", "art"].includes(category)) {
          return interaction.reply({ content: "❌ Jenis commission tidak valid.", ephemeral: true });
        }
        if (category === "skin") {
          return interaction.reply({
            content: "🧑‍🎨 Pilih ukuran skin:",
            components: [sizeMenu()],
            ephemeral: true
          });
        }
        if (category === "animasi") {
          return interaction.reply({
            content: "🎞️ Pilih kasta animasi yang kamu inginkan:",
            components: [animationStyleSelectMenu()],
            ephemeral: true
          });
        }
        if (category === "art") {
          return interaction.reply({
            content: "🎨 Pilih jenis Art yang kamu inginkan:",
            components: artTypeSelectMenus(),
            ephemeral: true
          });
        }
        return openOrder(interaction, category, null);
      }

      if (["dzs_claim","dzs_progress","dzs_waiting","dzs_completed"].includes(interaction.customId)) {
        if (!isStaff(interaction.member)) {
          return interaction.reply({
            content: "❌ Khusus Admin / Commission Staff.",
            ephemeral: true
          });
        }

        if (interaction.customId === "dzs_claim") {
          return claimTicket(interaction);
        }

        const map = {
          dzs_progress: "progress",
          dzs_waiting: "waiting",
          dzs_completed: "completed"
        };

        return setStatus(interaction, map[interaction.customId]);
      }

      if (interaction.customId === "dzs_close") {
        if (!isStaff(interaction.member)) {
          return interaction.reply({
            content: "❌ Khusus Admin / Commission Staff.",
            ephemeral: true
          });
        }
        return closeTicket(interaction);
      }

      if (interaction.customId.startsWith("dzs_rate_")) {
        const p = interaction.customId.split("_");
        const ticketId = Number(p[2]);
        const rating = Number(p[3]);
        const t = db.prepare("SELECT * FROM tickets WHERE guild_id=? AND id=?")
          .get(interaction.guildId, ticketId);
        const oid = t?.completed_order_id || t?.order_id;

        if (!t || !oid || t.user_id !== interaction.user.id || t.status !== "completed") {
          return interaction.reply({
            content: "❌ Rating ini bukan untuk order kamu.",
            ephemeral: true
          });
        }

        if (db.prepare("SELECT id FROM reviews WHERE guild_id=? AND category=? AND order_id=?").get(interaction.guildId, t.category, oid)) {
          return interaction.reply({
            content: "❌ Order ini sudah diberi feedback.",
            ephemeral: true
          });
        }

        const modal = new ModalBuilder()
          .setCustomId(`dzs_review_${t.category}_${oid}_${rating}`)
          .setTitle(`${oid} — ${rating} ⭐`);

        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId("comment")
              .setLabel("Review / Ulasan")
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true)
              .setMaxLength(1000)
          )
        );

        return interaction.showModal(modal);
      }
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId.startsWith("dzs_order_")) {
        const p = interaction.customId.split("_");
        return createTicket(
          interaction,
          p[2],
          p[3] === "none" ? null : p[3]
        );
      }

      if (interaction.customId.startsWith("dzs_review_")) {
        const p = interaction.customId.split("_");
        const category = p[2];
        const oid = p[3];
        const rating = Number(p[4]);
        const t = db.prepare("SELECT * FROM tickets WHERE guild_id=? AND category=? AND completed_order_id=?")
          .get(interaction.guildId, category, oid);

        if (!t || t.user_id !== interaction.user.id || t.status !== "completed") {
          return interaction.reply({
            content: "❌ Order tidak valid.",
            ephemeral: true
          });
        }

        if (db.prepare("SELECT id FROM reviews WHERE guild_id=? AND category=? AND order_id=?").get(interaction.guildId, t.category, oid)) {
          return interaction.reply({
            content: "❌ Feedback sudah ada.",
            ephemeral: true
          });
        }

        const comment = interaction.fields.getTextInputValue("comment");

        db.prepare(`
          INSERT INTO reviews(
            guild_id,user_id,order_id,worker_id,category,rating,comment,created_at
          ) VALUES(?,?,?,?,?,?,?,?)
        `).run(
          interaction.guildId,
          interaction.user.id,
          oid,
          t.worker_id,
          categoryLabel(t),
          rating,
          comment,
          now()
        );

        // V8.15: hitung feedback customer (termasuk yang baru masuk) dan beri role
        // reward bila target tercapai. Dijalankan paralel dengan proses di bawah
        // supaya tidak menambah waktu sebelum interaction.reply; hasilnya di-await
        // tepat sebelum log/reply. grantFeedbackReward tidak pernah throw.
        const rewardPromise = grantFeedbackReward(interaction.guild, interaction.user.id, interaction.member);

        // Feedback sudah masuk, ticket tidak lagi dianggap aktif.
        const feedbackSubmittedAt = now();
        db.prepare("UPDATE tickets SET status='archived',order_id=?,feedback_submitted_at=? WHERE channel_id=?")
          .run(archiveOrderId(t), feedbackSubmittedAt, t.channel_id);
        await compactActiveTickets(interaction.guildId, t.category);

        const feedbackChannel =
          interaction.guild.channels.cache.get(TESTIMONI_CHANNEL_ID);
        const workerProfile = await getWorkerProfile(interaction.guild, t.worker_id);

        if (feedbackChannel && feedbackChannel.isTextBased()) {
          const feedbackEmbed = new EmbedBuilder()
            .setTitle("💜 RATING WORKER")
            .setDescription(
              `━━━━━━━━━━━━━━━━\n` +
              `👤 **Worker:** ${t.worker_id ? `<@${t.worker_id}>` : "Belum ditentukan"}\n` +
              `📋 **Reviewer:** <@${interaction.user.id}>\n` +
              `⭐ **Rating:** ${"⭐".repeat(rating)}${"☆".repeat(5-rating)}\n` +
              `💬 **Review/Ulasan:** "${comment}"\n` +
              `🧾 **Order:** ${oid}\n` +
              `🛒 **Commission:** ${categoryLabel(t)}\n` +
              `━━━━━━━━━━━━━━━━`
            )
            .setFooter({ text: "DZS Commission System" })
            .setTimestamp();

          if (workerProfile) {
            feedbackEmbed.setAuthor({
              name: `Worker: ${workerProfile.name}`,
              iconURL: workerProfile.avatar || undefined
            });
            if (workerProfile.avatar) feedbackEmbed.setThumbnail(workerProfile.avatar);
          }

          await feedbackChannel.send({ embeds: [feedbackEmbed] });
        }

        const reward = await rewardPromise;

        const log = interaction.guild.channels.cache.get(process.env.LOG_CHANNEL_ID);
        if (log && log.isTextBased()) {
          await log.send(
            `⭐ Feedback **${oid}** — ${rating}/5 — reviewer <@${interaction.user.id}> — ` +
            `worker ${t.worker_id ? `<@${t.worker_id}>` : "N/A"}`
          ).catch(() => {});

          const rewardLog = feedbackRewardLogMessage(interaction.user.id, reward);
          if (rewardLog) {
            // parse: [] = tidak ada ping, supaya role reward tidak ikut ter-mention.
            await log.send({ content: rewardLog, allowedMentions: { parse: [] } }).catch(() => {});
          }
        }

        await interaction.reply({
          content: `✅ Feedback **${oid}** berhasil disimpan! 💜 Ticket akan dihapus dalam **15 detik**.` +
            feedbackRewardReplyNote(reward),
          ephemeral: true
        });

        // Schedule immediate cleanup and persist the timestamp so startup/interval
        // recovery can finish the deletion if this process restarts.
        const ticketChannelId = t.channel_id;
        const deleteFeedbackTicket = async () => {
          try {
            const ticketChannel = client.channels.cache.get(ticketChannelId) ||
              await client.channels.fetch(ticketChannelId).catch(() => null);
            if (!ticketChannel) {
              console.warn(`⚠️ Ticket channel ${ticketChannelId} tidak ditemukan saat cleanup feedback.`);
              return;
            }
            await ticketChannel.delete("DZS Commission feedback submitted (15s delay)");
            console.log(`🗑️ Ticket ${oid} / channel ${ticketChannelId} berhasil dihapus setelah feedback 15s.`);
          } catch (err) {
            console.error(`❌ Gagal menghapus ticket ${oid} / channel ${ticketChannelId} setelah feedback 15s:`, err);
          }
        };
        setTimeout(deleteFeedbackTicket, 15 * 1000);
      }
    }
  } catch (err) {
    console.error("❌ INTERACTION ERROR:", err);
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({
          content: `❌ Terjadi error saat menjalankan command.\n\`${String(err?.message || err).slice(0, 1500)}\``
        }).catch(() => {});
      } else {
        await interaction.reply({
          content: "❌ Terjadi error. Cek Deploy Logs Railway.",
          ephemeral: true
        }).catch(() => {});
      }
    }
  }
});

client.on("error", err => console.error("❌ DISCORD CLIENT ERROR:", err));
process.on("unhandledRejection", err => console.error("❌ UNHANDLED REJECTION:", err));
process.on("uncaughtException", err => console.error("❌ UNCAUGHT EXCEPTION:", err));

client.login(process.env.DISCORD_TOKEN)
  .catch(err => {
    console.error("❌ LOGIN DISCORD GAGAL.");
    console.error(err);
    process.exit(1);
  });
