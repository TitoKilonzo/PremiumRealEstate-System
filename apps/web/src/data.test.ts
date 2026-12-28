import {describe,it,expect} from 'vitest';
import {properties} from './data';
describe('Makazi catalogue seed data',()=>{
 it('contains Kenya listings with valid sale/rent types',()=>{expect(properties.length).toBeGreaterThan(0);expect(properties.every(p=>p.county && p.town && p.price>0)).toBe(true);expect(properties.every(p=>p.listing==='SALE'||p.listing==='RENT')).toBe(true);});
 it('uses unique property identifiers',()=>{expect(new Set(properties.map(p=>p.id)).size).toBe(properties.length);});
});
