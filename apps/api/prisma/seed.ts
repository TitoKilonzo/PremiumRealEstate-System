/**
 * Creates sample accounts with listings, inquiries and a chat.
 * Usage: `npm run db:seed -w @makazi/api`
 * Starting password: makazi@123 (override with SEED_PASSWORD, and SEED_ADMIN_PASSWORD for the admin).
 * Existing accounts keep their password unless SEED_RESET_PASSWORDS=true.
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient, Role, PropertyType, ListingType, PropertyStatus } from '@prisma/client';

const prisma = new PrismaClient();
const password = process.env.SEED_PASSWORD || 'makazi@123';
const adminPassword = process.env.SEED_ADMIN_PASSWORD || password;
const reset = process.env.SEED_RESET_PASSWORDS === 'true';
const domain = process.env.SEED_EMAIL_DOMAIN || 'makazi.com';

const people: [string, Role, string][] = [
  ['Wanjiku Kamau', Role.SELLER, '+254700000001'],
  ['Brian Otieno', Role.BUYER, '+254700000002'],
  ['Amina Hassan', Role.AGENT, '+254700000003'],
  ['Kevin Mutua', Role.LANDLORD, '+254700000004'],
  ['Faith Chebet', Role.TENANT, '+254700000005'],
  ['David Mwangi', Role.ADMIN, '+254700000006'],
];

const homes: [string, string, PropertyType, ListingType, number, number, string, string, string, PropertyStatus?][] = [
  ['The Greenview Residence', 'Wanjiku Kamau', 'APARTMENT', 'SALE', 18500000, 3, 'Nairobi', 'Kilimani', 'photo-1600607687939-ce8a6c25118c'],
  ['Riverside Garden Villa', 'Amina Hassan', 'HOUSE', 'RENT', 280000, 4, 'Nairobi', 'Riverside', 'photo-1600585154340-be6161a56a0c'],
  ['Azure Heights Apartment', 'Kevin Mutua', 'APARTMENT', 'RENT', 95000, 2, 'Nairobi', 'Westlands', 'photo-1600566753086-00f18fb6b3ea'],
  ['Coastal Horizon Villa', 'Amina Hassan', 'HOUSE', 'SALE', 35000000, 4, 'Mombasa', 'Nyali', 'photo-1613490493576-7fde63acd811'],
  ['Olive Court Townhouse', 'Wanjiku Kamau', 'HOUSE', 'SALE', 24500000, 4, 'Nairobi', 'Lavington', 'photo-1600607687920-4e2a09cf159d', PropertyStatus.UNDER_REVIEW],
];

async function main() {
  if (password.length < 10 || adminPassword.length < 10) throw new Error('Seed passwords need at least 10 characters');
  const userHash = await bcrypt.hash(password, 12);
  const adminHash = await bcrypt.hash(adminPassword, 12);
  const ids = new Map<string, string>();
  for (const [fullName, role, phone] of people) {
    const email = `${fullName.toLowerCase().replace(' ', '.')}@${domain}`;
    const passwordHash = role === Role.ADMIN ? adminHash : userHash;
    const user = await prisma.user.upsert({ where: { email }, create: { email, fullName, phone, passwordHash, roles: { create: [{ role }] } }, update: reset ? { passwordHash, tokenVersion: { increment: 1 } } : {} });
    ids.set(fullName, user.id);
    console.log(`${role.padEnd(9)} ${fullName.padEnd(15)} ${email}`);
  }

  const properties = [];
  for (const [title, owner, propertyType, listingType, price, bedrooms, county, town, photo, status] of homes) {
    const slug = title.toLowerCase().replace(/ /g, '-');
    properties.push(await prisma.property.upsert({
      where: { slug },
      update: {},
      create: {
        slug, title, propertyType, listingType, price, bedrooms, county, town, ownerId: ids.get(owner)!, status: status ?? PropertyStatus.PUBLISHED,
        description: `${title} in ${town}, ${county}. A well kept property with good access to shops and transport.`,
        images: { create: [{ imageUrl: `https://images.unsplash.com/${photo}?auto=format&fit=crop&w=1200&q=85` }] },
      },
    }));
  }

  const buyer = ids.get('Brian Otieno')!;
  const seller = ids.get('Wanjiku Kamau')!;
  await prisma.favorite.createMany({ data: [properties[0], properties[3]].map(p => ({ userId: buyer, propertyId: p.id })), skipDuplicates: true });
  if (!(await prisma.inquiry.count({ where: { senderId: buyer } })))
    await prisma.inquiry.create({ data: { senderId: buyer, propertyId: properties[0].id, message: 'Hello, is this apartment still available for viewing this weekend?' } });

  const [userAId, userBId] = [buyer, seller].sort();
  const conversation = await prisma.conversation.upsert({ where: { userAId_userBId: { userAId, userBId } }, create: { userAId, userBId }, update: {} });
  if (!(await prisma.message.count({ where: { conversationId: conversation.id } }))) {
    const start = Date.now() - 60_000;
    await prisma.message.createMany({ data: [
      { conversationId: conversation.id, senderId: buyer, body: 'Hi Wanjiku, I like the Greenview Residence.', createdAt: new Date(start) },
      { conversationId: conversation.id, senderId: seller, body: 'Thank you Brian. Would Saturday at 10am work for a viewing?', createdAt: new Date(start + 30_000) },
    ] });
  }
}

main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
