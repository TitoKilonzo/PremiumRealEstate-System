import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { PrismaClient, Role, PropertyStatus, PropertyType, ListingType } from '@prisma/client';
import { z } from 'zod';

const app = express();
const prisma = new PrismaClient();
const port = Number(process.env.PORT || 4000);
const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');

app.use(helmet());
app.use(cors({ origin: (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(x=>x.trim()), credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.get('/api/health', (_req,res)=>res.json({status:'ok',service:'makazi-api'}));

type AuthRequest = Request & { user?: { id:string; roles:Role[] } };
function auth(req:AuthRequest,res:Response,next:NextFunction) {
  const token=req.headers.authorization?.replace(/^Bearer\s+/,'');
  if(!token) return res.status(401).json({error:'Authentication required'});
  try { req.user=jwt.verify(token,secret!) as {id:string;roles:Role[]}; next(); }
  catch { return res.status(401).json({error:'Invalid or expired session'}); }
}
function allow(...roles:Role[]) { return (req:AuthRequest,res:Response,next:NextFunction)=> {
  if(!req.user || !roles.some(r=>req.user!.roles.includes(r))) return res.status(403).json({error:'Insufficient permissions'});
  next();
};}
const registerSchema=z.object({fullName:z.string().min(2).max(100),email:z.string().email().max(254),password:z.string().min(10).max(72),phone:z.string().max(25).optional(),role:z.enum(['BUYER','TENANT','SELLER','LANDLORD','AGENT']).default('BUYER')});
app.post('/api/auth/register', async(req,res,next)=>{
  try {
    const data=registerSchema.parse(req.body);
    const exists=await prisma.user.findUnique({where:{email:data.email.toLowerCase()}});
    if(exists) return res.status(409).json({error:'An account with this email already exists'});
    const passwordHash=await bcrypt.hash(data.password,12);
    const user=await prisma.user.create({data:{fullName:data.fullName,email:data.email.toLowerCase(),phone:data.phone,passwordHash,roles:{create:[{role:data.role as Role}] }},include:{roles:true}});
    const token=jwt.sign({id:user.id,roles:user.roles.map(r=>r.role)},secret!,{expiresIn:process.env.JWT_EXPIRES_IN||'1d'});
    res.status(201).json({token,user:{id:user.id,fullName:user.fullName,email:user.email,roles:user.roles.map(r=>r.role)}});
  } catch(e){next(e);}
});
app.post('/api/auth/login',async(req,res,next)=>{
  try {
    const data=z.object({email:z.string().email(),password:z.string().min(1)}).parse(req.body);
    const user=await prisma.user.findUnique({where:{email:data.email.toLowerCase()},include:{roles:true}});
    if(!user || !(await bcrypt.compare(data.password,user.passwordHash))) return res.status(401).json({error:'Invalid email or password'});
    const roles=user.roles.map(r=>r.role);
    const token=jwt.sign({id:user.id,roles},secret!,{expiresIn:process.env.JWT_EXPIRES_IN||'1d'});
    res.json({token,user:{id:user.id,fullName:user.fullName,email:user.email,roles}});
  }catch(e){next(e);}
});
app.get('/api/me',auth,async(req:AuthRequest,res,next)=>{
  try { const u=await prisma.user.findUnique({where:{id:req.user!.id},select:{id:true,fullName:true,email:true,phone:true,roles:{select:{role:true}}}}); res.json({user:u}); }catch(e){next(e);}
});
app.get('/api/properties',async(req,res,next)=>{
  try {
    const page=Math.max(1,Number(req.query.page)||1), limit=Math.min(24,Math.max(1,Number(req.query.limit)||12));
    const where:any={status:PropertyStatus.PUBLISHED};
    if(req.query.q) where.OR=[{title:{contains:String(req.query.q),mode:'insensitive'}},{town:{contains:String(req.query.q),mode:'insensitive'}},{county:{contains:String(req.query.q),mode:'insensitive'}}];
    if(req.query.county) where.county={equals:String(req.query.county),mode:'insensitive'};
    if(req.query.type && Object.values(PropertyType).includes(String(req.query.type).toUpperCase() as PropertyType)) where.propertyType=String(req.query.type).toUpperCase();
    if(req.query.listing && Object.values(ListingType).includes(String(req.query.listing).toUpperCase() as ListingType)) where.listingType=String(req.query.listing).toUpperCase();
    if(req.query.minPrice || req.query.maxPrice) where.price={...(req.query.minPrice?{gte:Number(req.query.minPrice)}:{}),...(req.query.maxPrice?{lte:Number(req.query.maxPrice)}:{})};
    const [items,total]=await prisma.$transaction([
      prisma.property.findMany({where,skip:(page-1)*limit,take:limit,orderBy:{createdAt:'desc'},select:{id:true,title:true,slug:true,description:true,propertyType:true,listingType:true,price:true,bedrooms:true,bathrooms:true,areaSqm:true,county:true,town:true,images:{orderBy:{position:'asc'},take:1},owner:{select:{fullName:true}}}}),
      prisma.property.count({where})
    ]);
    res.json({items,total,page,limit,pages:Math.ceil(total/limit)});
  }catch(e){next(e);}
});
app.get('/api/properties/:slug',async(req,res,next)=>{
  try {const item=await prisma.property.findUnique({where:{slug:req.params.slug},include:{images:{orderBy:{position:'asc'}},amenities:{include:{amenity:true}},owner:{select:{id:true,fullName:true,phone:true}}}}); if(!item||item.status!==PropertyStatus.PUBLISHED)return res.status(404).json({error:'Property not found'});res.json({item});}catch(e){next(e);}
});
const propertySchema=z.object({title:z.string().min(8).max(140),description:z.string().min(30).max(8000),propertyType:z.nativeEnum(PropertyType),listingType:z.nativeEnum(ListingType),price:z.number().positive(),bedrooms:z.number().int().min(0).max(30).optional(),bathrooms:z.number().int().min(0).max(30).optional(),areaSqm:z.number().positive().optional(),county:z.string().min(2).max(80),town:z.string().min(2).max(100),address:z.string().max(200).optional(),images:z.array(z.string().url()).max(15).default([])});
app.post('/api/properties',auth,allow(Role.SELLER,Role.LANDLORD,Role.AGENT,Role.ADMIN),async(req:AuthRequest,res,next)=>{
  try {const d=propertySchema.parse(req.body);const slug=d.title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')+'-'+Math.random().toString(36).slice(2,7);
    const item=await prisma.property.create({data:{...d,price:d.price,ownerId:req.user!.id,slug,status:PropertyStatus.UNDER_REVIEW,images:{create:d.images.map((imageUrl,position)=>({imageUrl,position}))}},include:{images:true}});
    res.status(201).json({item});
  }catch(e){next(e);}
});
app.patch('/api/properties/:id',auth,async(req:AuthRequest,res,next)=>{
  try {const item=await prisma.property.findUnique({where:{id:req.params.id}});if(!item)return res.status(404).json({error:'Property not found'});if(item.ownerId!==req.user!.id&&!req.user!.roles.includes(Role.ADMIN))return res.status(403).json({error:'Not your listing'});
    const d=propertySchema.partial().parse(req.body);const {images,...fields}=d;const updated=await prisma.property.update({where:{id:item.id},data:fields});res.json({item:updated});
  }catch(e){next(e);}
});
app.patch('/api/admin/properties/:id/review',auth,allow(Role.ADMIN),async(req:AuthRequest,res,next)=>{
 try{const d=z.object({status:z.enum(['PUBLISHED','REJECTED'])}).parse(req.body);const item=await prisma.property.update({where:{id:req.params.id},data:{status:d.status as PropertyStatus}});await prisma.auditLog.create({data:{userId:req.user!.id,action:'PROPERTY_REVIEW_'+d.status,entity:'Property',entityId:item.id}});res.json({item});}catch(e){next(e);}
});
app.post('/api/favorites/:propertyId',auth,async(req:AuthRequest,res,next)=>{
 try{const favorite=await prisma.favorite.upsert({where:{userId_propertyId:{userId:req.user!.id,propertyId:req.params.propertyId}},create:{userId:req.user!.id,propertyId:req.params.propertyId},update:{}});res.status(201).json({favorite});}catch(e){next(e);}
});
app.delete('/api/favorites/:propertyId',auth,async(req:AuthRequest,res,next)=>{
 try{await prisma.favorite.deleteMany({where:{userId:req.user!.id,propertyId:req.params.propertyId}});res.status(204).end();}catch(e){next(e);}
});
app.post('/api/inquiries',auth,async(req:AuthRequest,res,next)=>{
 try{const d=z.object({propertyId:z.string().uuid(),message:z.string().min(10).max(2000)}).parse(req.body);const item=await prisma.inquiry.create({data:{...d,senderId:req.user!.id}});res.status(201).json({item});}catch(e){next(e);}
});
app.get('/api/my/properties',auth,async(req:AuthRequest,res,next)=>{
 try{const items=await prisma.property.findMany({where:{ownerId:req.user!.id},orderBy:{createdAt:'desc'},take:50,select:{id:true,title:true,slug:true,status:true,price:true,county:true,town:true,createdAt:true}});res.json({items});}catch(e){next(e);}
});
app.use((err:any,_req:Request,res:Response,_next:NextFunction)=>{
 if(err instanceof z.ZodError)return res.status(400).json({error:'Validation failed',details:err.flatten()});
 console.error(err);
 res.status(500).json({error:process.env.NODE_ENV==='production'?'An unexpected error occurred':err.message||'Internal server error'});
});
const server=app.listen(port,()=>console.log(`Makazi API listening on ${port}`));
process.on('SIGTERM',async()=>{server.close();await prisma.$disconnect();});
