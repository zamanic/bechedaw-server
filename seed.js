import "dotenv/config";
import { randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { MongoClient, ObjectId } from "mongodb";

/**
 * Bechedaw database seed — `npm run seed`.
 *
 * Idempotent: every document is matched on a natural key and upserted, so
 * running it twice leaves exactly the same data (no duplicate accounts, no
 * runaway `_id`s). Natural keys:
 *
 *   user                → email
 *   categories          → slug
 *   listings            → sellerEmail + title
 *   orders              → buyerEmail + listingTitle
 *   payments            → orderId (also unique-indexed)
 *   reviews             → orderId (also unique-indexed)
 *   sellerApplications  → userId (also unique-indexed)
 *   notifications       → userId + type + title
 *
 * Read `data/categories.json` and `data/listings.json` so the catalogue is data,
 * not code. See `.project/CONTRACT.md` §2 for the document shapes.
 */

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is not set. Copy .env.example to .env and fill it in.");
const DB_NAME = process.env.DB_NAME || "bechedaw";

/**
 * Seeded photographs live in the client's `public/images/` folder and are
 * served from the web root, so every value stored on a document is a
 * root-relative path:
 *
 *   avatars     → /images/avatars/{email local-part}.jpg
 *   categories  → /images/categories/{slug}.jpg
 *   listings    → /images/listings/{NN}-a.jpg and {NN}-b.jpg (row order in data/listings.json)
 *   KYC sample  → /images/kyc/document.jpg
 */
const avatarImage = (email) => `/images/avatars/${email.split("@")[0]}.jpg`;
const categoryImage = (slug) => `/images/categories/${slug}.jpg`;
const listingImages = (index) => {
  const nn = String(index + 1).padStart(2, "0");
  return [`/images/listings/${nn}-a.jpg`, `/images/listings/${nn}-b.jpg`];
};
const KYC_DOCUMENT_IMAGE = "/images/kyc/document.jpg";

const DAY = 24 * 60 * 60 * 1000;
function daysAgo(days, hour = 7) {
  const d = new Date(Date.now() - days * DAY);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
}

/**
 * BetterAuth's credential hash, replicated exactly so a seeded account can sign
 * in through the normal email/password flow. Source of truth:
 * `better-auth/dist/crypto/password.mjs` → scrypt(N=16384, r=16, p=1, dkLen=64),
 * stored as `salt:key`, both halves hex.
 */
function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = scryptSync(password.normalize("NFKC"), salt, 64, {
    N: 16384,
    r: 16,
    p: 1,
    maxmem: 128 * 16384 * 16 * 2,
  });
  return `${salt}:${key.toString("hex")}`;
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

const USERS = [
  {
    email: "admin@bechedaw.com",
    password: "Admin123",
    name: "Ahsan Zaman",
    role: "admin",
    phone: "+880 1711 000 101",
    address: "Gulshan 2, Dhaka 1212",
    bio: "Runs the Bechedaw moderation desk — approves listings and seller applications, watches the order queue and keeps the marketplace honest.",
    imagePrompt: "Head and shoulders portrait of a calm South Asian man in his forties in a charcoal shirt, plain warm neutral background, soft daylight, documentary business portrait, no text",
  },
  {
    email: "seller@bechedaw.com",
    password: "Seller123",
    name: "Tanvir Hasan",
    role: "seller",
    sellerStatus: "approved",
    businessName: "Tanvir Electronics & Home",
    businessDescription: "Eight years buying, testing and reselling home electronics and appliances across Dhaka. Every unit is powered on and checked in front of the buyer.",
    phone: "+880 1711 000 202",
    address: "Bashundhara R/A, Dhaka 1229",
    imagePrompt: "Head and shoulders portrait of a friendly South Asian man in his thirties wearing a simple dark green polo, tidy electronics shop blurred behind, warm daylight, documentary portrait, no text",
  },
  {
    email: "rima@bechedaw.com",
    password: "Seller123",
    name: "Rima Chowdhury",
    role: "seller",
    sellerStatus: "approved",
    businessName: "Rima's Closet",
    businessDescription: "Handpicked sarees, panjabis and accessories, plus a growing shelf of Bangla literature. Nothing is listed that I would not wear or read myself.",
    phone: "+880 1711 000 203",
    address: "Dhanmondi 27, Dhaka 1209",
    imagePrompt: "Head and shoulders portrait of a warm South Asian woman in her thirties in a deep teal kurti, colourful textile shelves softly blurred behind, natural window light, documentary portrait, no text",
  },
  {
    email: "sakib@bechedaw.com",
    password: "Seller123",
    name: "Sakib Rahman",
    role: "seller",
    sellerStatus: "approved",
    businessName: "Dhaka Gadget Hub",
    businessDescription: "Phones, laptops, cameras and consoles with honest condition reports and battery health checks. Buy with confidence, verify in person.",
    phone: "+880 1711 000 204",
    address: "Uttara Sector 7, Dhaka 1230",
    imagePrompt: "Head and shoulders portrait of a confident South Asian man in his late twenties wearing a light blue shirt, clean gadget workbench blurred behind, soft daylight, documentary portrait, no text",
  },
  {
    email: "pending@bechedaw.com",
    password: "Seller123",
    name: "Nabila Islam",
    role: "seller",
    sellerStatus: "pending",
    businessName: "Nabila Home Store",
    businessDescription: "Home decor and small appliances sourced from trusted importers. Application submitted and awaiting Bechedaw verification.",
    phone: "+880 1711 000 205",
    address: "Mirpur DOHS, Dhaka 1216",
    imagePrompt: "Head and shoulders portrait of a calm South Asian woman in her late twenties in a light grey top, soft neutral wall behind, natural daylight, documentary portrait, no text",
  },
  {
    email: "buyer@bechedaw.com",
    password: "Buyer123",
    name: "Farhan Ahmed",
    role: "user",
    phone: "+880 1711 000 301",
    address: "Mohammadpur, Dhaka 1207",
    bio: "Furnishing a first flat one honest second-hand purchase at a time.",
    imagePrompt: "Head and shoulders portrait of a cheerful South Asian man in his mid twenties in a casual maroon t-shirt, bright apartment wall behind, natural daylight, lifestyle portrait, no text",
  },
  {
    email: "maya@bechedaw.com",
    password: "Buyer123",
    name: "Maya Rahman",
    role: "user",
    phone: "+880 1711 000 302",
    address: "Banani, Dhaka 1213",
    bio: "Designs from a home workshop and keeps the equipment that matters on a careful upgrade cycle.",
    imagePrompt: "Head and shoulders portrait of a poised South Asian woman in her thirties in a linen shirt, light workspace blurred behind, soft daylight, documentary portrait, no text",
  },
  {
    email: "arif@bechedaw.com",
    password: "Buyer123",
    name: "Arif Hossain",
    role: "user",
    phone: "+880 1711 000 303",
    address: "Agrabad, Chattogram 4100",
    bio: "Buys practical things that last — appliances, tools and the occasional motorcycle.",
    imagePrompt: "Head and shoulders portrait of a steady South Asian man in his forties in a checked shirt, workshop wall blurred behind, warm daylight, documentary portrait, no text",
  },
  {
    email: "banned@bechedaw.com",
    password: "Buyer123",
    name: "Banned Demo User",
    role: "user",
    isBanned: true,
    phone: "+880 1711 000 999",
    address: "Mirpur, Dhaka 1210",
    bio: "Seeded suspended account — sign-in is refused with an account-banned message.",
  },
  {
    email: "rejected@bechedaw.com",
    password: "Seller123",
    name: "Rejected Applicant",
    role: "user",
    sellerStatus: "rejected",
    phone: "+880 1711 000 998",
    address: "Uttara, Dhaka 1230",
    bio: "Seeded account whose seller application was rejected.",
  },
  {
    email: "rumi@bechedaw.com",
    password: "Buyer123",
    name: "Rumi Akter",
    role: "user",
    phone: "+880 1711 000 304",
    address: "Khulna 9100",
    bio: "Collects handwoven textiles and reads more than she should.",
    imagePrompt: "Head and shoulders portrait of a serene South Asian woman in her twenties in a soft mustard kurta, plain pale wall behind, gentle daylight, documentary portrait, no text",
  },
];

/* ------------------------------------------------------------------ */
/* Orders, seeded to exercise every branch of the status machine       */
/* ------------------------------------------------------------------ */

const ORDERS = [
  { listingTitle: "iPhone 12 Pro 128GB — Pacific Blue", buyer: "buyer@bechedaw.com", status: "delivered", paymentStatus: "paid", days: 38, paidDays: 37, txn: "pi_seed_iphone_farhan", address: "42 Mohakhali C/A, Dhaka 1212" },
  { listingTitle: "PlayStation 5 Slim Digital Edition + 1 Controller", buyer: "maya@bechedaw.com", status: "delivered", paymentStatus: "paid", days: 30, paidDays: 29, txn: "pi_seed_ps5_maya", address: "House 14, Road 11, Banani, Dhaka 1213" },
  { listingTitle: "Walton 1.5 Ton Inverter Split AC", buyer: "arif@bechedaw.com", status: "delivered", paymentStatus: "paid", days: 25, paidDays: 24, txn: "pi_seed_walton_arif", address: "Flat 5B, CDA Avenue, Agrabad, Chattogram 4100" },
  { listingTitle: "Handwoven Jamdani Silk Saree — Deep Teal", buyer: "rumi@bechedaw.com", status: "delivered", paymentStatus: "paid", days: 16, paidDays: 15, txn: "pi_seed_jamdani_rumi", address: "27 KDA Avenue, Khulna 9100" },
  { listingTitle: "Six-Seater Dining Table Set — Sold", buyer: "arif@bechedaw.com", status: "delivered", paymentStatus: "paid", days: 48, paidDays: 47, txn: "pi_seed_dining_arif", address: "Flat 5B, CDA Avenue, Agrabad, Chattogram 4100" },
  { listingTitle: "MacBook Air M1 8GB / 256GB — Space Grey", buyer: "buyer@bechedaw.com", status: "shipped", paymentStatus: "paid", days: 9, paidDays: 8, txn: "pi_seed_macbook_farhan", address: "42 Mohakhali C/A, Dhaka 1212" },
  { listingTitle: "Humayun Ahmed Collection — 32 Books", buyer: "arif@bechedaw.com", status: "shipped", paymentStatus: "paid", days: 7, paidDays: 6, txn: "pi_seed_humayun_arif", address: "Flat 5B, CDA Avenue, Agrabad, Chattogram 4100" },
  { listingTitle: "Solid Teak Study Desk with Two Drawers", buyer: "maya@bechedaw.com", status: "confirmed", paymentStatus: "paid", days: 4, paidDays: 3, txn: "pi_seed_teakdesk_maya", address: "House 14, Road 11, Banani, Dhaka 1213" },
  { listingTitle: "Ergonomic Mesh Office Chair with Lumbar Support", buyer: "rumi@bechedaw.com", status: "confirmed", paymentStatus: "paid", days: 3, paidDays: 2, txn: "pi_seed_chair_rumi", address: "27 KDA Avenue, Khulna 9100" },
  { listingTitle: "Honda CB Shine 125 (2021) — Single Owner", buyer: "arif@bechedaw.com", status: "pending", paymentStatus: "unpaid", days: 2, address: "Flat 5B, CDA Avenue, Agrabad, Chattogram 4100" },
  { listingTitle: "Canon EOS 200D DSLR with 18-55mm Kit Lens", buyer: "rumi@bechedaw.com", status: "pending", paymentStatus: "unpaid", days: 1, address: "27 KDA Avenue, Khulna 9100" },
  { listingTitle: "Dell 24-inch IPS Monitor — P2419H", buyer: "buyer@bechedaw.com", status: "cancelled", paymentStatus: "unpaid", days: 12, address: "42 Mohakhali C/A, Dhaka 1212", note: "Buyer found a larger panel locally." },
  { listingTitle: "Nike Air Zoom Pegasus 38 — US 9", buyer: "maya@bechedaw.com", status: "cancelled", paymentStatus: "unpaid", days: 10, address: "House 14, Road 11, Banani, Dhaka 1213", note: "Size did not fit." },
  { listingTitle: "Samsung 320L Double Door Refrigerator", buyer: "rumi@bechedaw.com", status: "refunded", paymentStatus: "refunded", days: 20, paidDays: 19, txn: "pi_seed_samsung_rumi", address: "27 KDA Avenue, Khulna 9100", note: "Transit damage; refunded in full by admin." },
];

/* Reviews are only ever written by the buyer of a delivered order (BINV-007). */
const REVIEWS = [
  { listingTitle: "iPhone 12 Pro 128GB — Pacific Blue", buyer: "buyer@bechedaw.com", rating: 5, comment: "Battery health matched the listing exactly and the seller let me test everything. Genuinely no surprises, which is rare." },
  { listingTitle: "PlayStation 5 Slim Digital Edition + 1 Controller", buyer: "maya@bechedaw.com", rating: 5, comment: "Arrived double-boxed and runs silent. The controller has zero stick drift after a month of use." },
  { listingTitle: "Walton 1.5 Ton Inverter Split AC", buyer: "arif@bechedaw.com", rating: 4, comment: "Cools my room fast and the installer recommendation was solid. Docking one star only because uninstall took a day longer than planned." },
  { listingTitle: "Handwoven Jamdani Silk Saree — Deep Teal", buyer: "rumi@bechedaw.com", rating: 5, comment: "The weave is beautiful and exactly as photographed. Packed in a muslin bag, arrived without a single crease problem." },
  { listingTitle: "Six-Seater Dining Table Set — Sold", buyer: "arif@bechedaw.com", rating: 4, comment: "Solid table, joints still tight. Two chairs needed a light tightening, but the seller was upfront about the wear beforehand." },
];

/* ------------------------------------------------------------------ */
/* Write                                                               */
/* ------------------------------------------------------------------ */

const client = new MongoClient(uri, { appName: "Bechedaw" });
const categoriesData = JSON.parse(readFileSync(new URL("./data/categories.json", import.meta.url), "utf8"));
const listingsData = JSON.parse(readFileSync(new URL("./data/listings.json", import.meta.url), "utf8"));

const userByName = (email) => USERS.find((u) => u.email === email);

async function seedUsers(db) {
  const users = db.collection("users");
  const accounts = db.collection("account");
  const byEmail = new Map();

  for (const spec of USERS) {
    const now = new Date();
    const existing = await users.findOne({ email: spec.email });
    let _id;

    const base = {
      name: spec.name,
      role: spec.role,
      sellerStatus: spec.sellerStatus ?? null,
      phone: spec.phone,
      address: spec.address,
      bio: spec.bio ?? "",
      businessName: spec.businessName ?? "",
      businessDescription: spec.businessDescription ?? "",
      ...(spec.isBanned !== undefined ? { isBanned: spec.isBanned } : {}),
      image: avatarImage(spec.email),
      updatedAt: now,
    };

    if (existing) {
      _id = existing._id;
      await users.updateOne({ _id }, { $set: base });
    } else {
      _id = new ObjectId();
      await users.insertOne({
        _id,
        email: spec.email,
        emailVerified: true,
        isBanned: Boolean(spec.isBanned),
        wishlist: [],
        wishlistPriceMap: {},
        createdAt: now,
        ...base,
      });
    }

    // The credential row is what sign-in reads; only created when missing so a
    // re-run never clobbers a password that was changed later.
    const account = await accounts.findOne({ userId: _id, providerId: "credential" });
    if (!account) {
      await accounts.insertOne({
        _id: new ObjectId(),
        userId: _id,
        accountId: String(_id),
        providerId: "credential",
        password: hashPassword(spec.password),
        createdAt: now,
        updatedAt: now,
      });
    }

    byEmail.set(spec.email, { _id, name: spec.name, email: spec.email, image: base.image });
  }

  return byEmail;
}

async function seedCategories(db) {
  const categories = db.collection("categories");
  const byName = new Map();

  for (const spec of categoriesData) {
    const now = new Date();
    const doc = {
      name: spec.name,
      slug: spec.slug,
      description: spec.description,
      icon: spec.icon ?? "Package",
      image: categoryImage(spec.slug),
      isActive: true,
      updatedAt: now,
    };
    const saved = await categories.findOneAndUpdate(
      { slug: spec.slug },
      { $set: doc, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: "after" }
    );
    byName.set(spec.name, saved);
  }

  return byName;
}

async function seedListings(db, users, categories) {
  const listings = db.collection("listings");
  const byTitle = new Map();

  for (const [index, spec] of listingsData.entries()) {
    const seller = users.get(spec.sellerEmail);
    const category = categories.get(spec.category);
    if (!seller) throw new Error(`Listing "${spec.title}" references unknown seller ${spec.sellerEmail}.`);
    if (!category) throw new Error(`Listing "${spec.title}" references unknown category ${spec.category}.`);

    const createdAt = daysAgo(spec.createdDaysAgo);
    const doc = {
      title: spec.title,
      description: spec.description,
      images: listingImages(index),
      price: spec.price,
      categoryId: category._id,
      categoryName: category.name,
      categorySlug: category.slug,
      condition: spec.condition,
      location: spec.location,
      tags: spec.tags ?? [],
      specs: spec.specs ?? {},
      sellerId: String(seller._id),
      sellerName: seller.name,
      sellerImage: seller.image,
      status: spec.status ?? "active",
      isFeatured: Boolean(spec.isFeatured),
      isDeleted: Boolean(spec.isDeleted),
      views: spec.views ?? 0,
      rejectionReason: spec.rejectionReason ?? "",
      updatedAt: createdAt,
    };

    const saved = await listings.findOneAndUpdate(
      { sellerEmail: spec.sellerEmail, title: spec.title },
      { $set: doc, $setOnInsert: { createdAt, sellerEmail: spec.sellerEmail } },
      { upsert: true, returnDocument: "after" }
    );
    byTitle.set(spec.title, saved);
  }

  return byTitle;
}

async function seedOrders(db, users, listings) {
  const orders = db.collection("orders");
  const payments = db.collection("payments");
  const written = new Map();

  for (const spec of ORDERS) {
    const listing = listings.get(spec.listingTitle);
    if (!listing) throw new Error(`Order references unknown listing "${spec.listingTitle}".`);
    const buyer = users.get(spec.buyer);
    const seller = users.get(listing.sellerEmail);
    const createdAt = daysAgo(spec.days);

    const timeline = [{ status: "pending", note: "Order placed. Awaiting payment.", at: createdAt }];
    if (spec.txn) timeline.push({ status: "paid", note: "Payment received via stripe (seed).", at: daysAgo(spec.paidDays, 9) });

    const doc = {
      buyerId: String(buyer._id),
      buyerName: buyer.name,
      buyerEmail: buyer.email,
      sellerId: String(seller._id),
      sellerName: seller.name,
      sellerEmail: seller.email,
      listingId: listing._id,
      listingSnapshot: {
        title: listing.title,
        image: listing.images?.[0] ?? "",
        price: listing.price,
        condition: listing.condition,
        categoryName: listing.categoryName,
      },
      amount: listing.price,
      status: spec.status,
      paymentStatus: spec.paymentStatus,
      shippingAddress: spec.address,
      note: spec.note ?? "",
      timeline,
      updatedAt: createdAt,
    };

    const saved = await orders.findOneAndUpdate(
      { buyerEmail: spec.buyer, listingTitle: spec.listingTitle },
      { $set: { ...doc, listingTitle: spec.listingTitle }, $setOnInsert: { createdAt } },
      { upsert: true, returnDocument: "after" }
    );
    written.set(spec.listingTitle, saved);

    if (spec.txn) {
      await payments.findOneAndUpdate(
        { orderId: saved._id },
        {
          $set: {
            orderId: saved._id,
            buyerId: String(buyer._id),
            sellerId: String(seller._id),
            transactionId: spec.txn,
            amount: listing.price,
            currency: "BDT",
            method: "stripe",
            status: spec.paymentStatus === "refunded" ? "refunded" : "paid",
            gatewayResponse: { seeded: true },
            paidAt: daysAgo(spec.paidDays ?? spec.days, 9),
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: daysAgo(spec.paidDays ?? spec.days, 9) },
        },
        { upsert: true, returnDocument: "after" }
      );
    }
  }

  return written;
}

async function seedReviews(db, users, listings, orders) {
  const reviews = db.collection("reviews");

  for (const spec of REVIEWS) {
    const listing = listings.get(spec.listingTitle);
    const buyer = users.get(spec.buyer);
    const order = orders.get(spec.listingTitle);
    if (!listing || !order) continue;

    const createdAt = daysAgo(Math.max(1, (order.createdAt ? 0 : 0) + 2), 11);
    await reviews.findOneAndUpdate(
      { orderId: order._id },
      {
        $set: {
          listingId: listing._id,
          sellerId: listing.sellerId,
          buyerId: String(buyer._id),
          buyerName: buyer.name,
          buyerImage: buyer.image,
          rating: spec.rating,
          comment: spec.comment,
          updatedAt: createdAt,
        },
        $setOnInsert: { orderId: order._id, createdAt },
      },
      { upsert: true }
    );
  }
}

async function seedSellerApplications(db, users) {
  const applications = db.collection("sellerApplications");
  const now = new Date();

  const specs = [
    { email: "seller@bechedaw.com", status: "approved", reviewNote: "Documents verified. Welcome to Bechedaw.", days: 60 },
    { email: "rima@bechedaw.com", status: "approved", reviewNote: "Documents verified. Welcome to Bechedaw.", days: 55 },
    { email: "sakib@bechedaw.com", status: "approved", reviewNote: "Documents verified. Welcome to Bechedaw.", days: 50 },
    { email: "pending@bechedaw.com", status: "pending", reviewNote: "", days: 2 },
  ];

  for (const spec of specs) {
    const user = users.get(spec.email);
    const createdAt = daysAgo(spec.days);
    await applications.updateOne(
      { userId: String(user._id) },
      {
        $set: {
          applicantName: user.name,
          applicantEmail: user.email,
          businessName: userByName(spec.email)?.businessName ?? user.name,
          businessDescription: userByName(spec.email)?.businessDescription ?? "",
          nidOrDocument: KYC_DOCUMENT_IMAGE,
          status: spec.status,
          reviewNote: spec.reviewNote,
          reviewedAt: spec.status === "pending" ? null : daysAgo(spec.days - 1),
          updatedAt: now,
        },
        $setOnInsert: { userId: String(user._id), createdAt },
      },
      { upsert: true }
    );
  }
}

async function seedNotifications(db, users) {
  const notifications = db.collection("notifications");

  const specs = [
    { email: "buyer@bechedaw.com", type: "payment_success", title: "Payment successful", message: "Your payment of BDT 62,000 for the iPhone 12 Pro was confirmed.", link: "/dashboard/user/orders", days: 37 },
    { email: "buyer@bechedaw.com", type: "order_status", title: "Your order has shipped", message: "The MacBook Air M1 is on its way.", link: "/dashboard/user/orders", days: 8 },
    { email: "seller@bechedaw.com", type: "order_placed", title: "New order received", message: "A buyer placed an order for the LG 7kg Front Load Washing Machine.", link: "/dashboard/seller/sales", days: 4 },
    { email: "seller@bechedaw.com", type: "listing_approved", title: "Listing approved", message: "Your Wal-1.5 Ton Inverter Split AC listing is now live on Bechedaw.", link: "/dashboard/seller/listings", days: 27 },
    { email: "sakib@bechedaw.com", type: "listing_rejected", title: "Listing rejected", message: "The Replica AirPods Pro listing was rejected — Bechedaw only permits genuine goods.", link: "/dashboard/seller/listings", days: 5 },
    { email: "pending@bechedaw.com", type: "seller_approved", title: "Application received", message: "Thanks for applying to sell on Bechedaw. Our team is reviewing your documents.", link: "/become-a-seller", days: 2 },
    { email: "rumi@bechedaw.com", type: "order_status", title: "Order delivered", message: "Your Handwoven Jamdani Silk Saree was delivered. You can leave a review now.", link: "/dashboard/user/orders", days: 15 },
  ];

  for (const spec of specs) {
    const user = users.get(spec.email);
    const createdAt = daysAgo(spec.days, 12);
    await notifications.updateOne(
      { userId: String(user._id), type: spec.type, title: spec.title },
      {
        $set: { message: spec.message, link: spec.link, isRead: spec.days > 20 },
        $setOnInsert: { userId: String(user._id), type: spec.type, title: spec.title, createdAt },
      },
      { upsert: true }
    );
  }
}

async function main() {
  await client.connect();
  const db = client.db(DB_NAME);

  const users = await seedUsers(db);
  const categories = await seedCategories(db);
  const listings = await seedListings(db, users, categories);
  const orders = await seedOrders(db, users, listings);
  await seedReviews(db, users, listings, orders);
  await seedSellerApplications(db, users);
  await seedNotifications(db, users);

  const [userCount, catCount, listingCount, orderCount, payCount, reviewCount] = await Promise.all([
    db.collection("users").countDocuments(),
    db.collection("categories").countDocuments(),
    db.collection("listings").countDocuments(),
    db.collection("orders").countDocuments(),
    db.collection("payments").countDocuments(),
    db.collection("reviews").countDocuments(),
  ]);

  console.log(`\nSeeded database "${DB_NAME}"`);
  console.log(`  user               ${userCount}`);
  console.log(`  categories         ${catCount}`);
  console.log(`  listings           ${listingCount}`);
  console.log(`  orders             ${orderCount}`);
  console.log(`  payments           ${payCount}`);
  console.log(`  reviews            ${reviewCount}`);
  console.log("\nSign in with any of these accounts:");
  console.log("  admin    admin@bechedaw.com    Admin123");
  console.log("  seller   seller@bechedaw.com   Seller123   (approved)");
  console.log("  seller   pending@bechedaw.com  Seller123   (pending — no listing rights)");
  console.log("  buyer    buyer@bechedaw.com    Buyer123");
  console.log("  seller   rima@bechedaw.com     Seller123   (approved)");
  console.log("  seller   sakib@bechedaw.com    Seller123   (approved)");
  console.log("  buyer    maya@bechedaw.com     Buyer123");
  console.log("  buyer    arif@bechedaw.com     Buyer123");
  console.log("  buyer    rumi@bechedaw.com     Buyer123");
}

try {
  await main();
} catch (error) {
  console.error("\nSeed failed:", error?.message ?? error);
  process.exitCode = 1;
} finally {
  await client.close();
}
