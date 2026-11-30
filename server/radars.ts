import {z} from 'zod';
// Radar calibration (config/radars.json): per-map pos_x/pos_y/scale from CS2's
// resource/overviews/<map>.txt, an optional pixel size for non-1024 images, and an optional
// custom image under public/radars/ (drop-in) or public/uploads/radars/ (admin upload).
// The admin panel edits this file through PUT /api/radars; a map without a valid entry has no
// radar at all — never a made-up one.
const radarImage=z.string().trim().max(260)
 .refine(value=>value===''||/^(uploads\/radars\/|radars\/)[\w.\- ]+$/.test(value),'image must be a file under radars/ or uploads/radars/');
// A lower floor of a two-level map (Nuke, Vertigo): players below `belowZ` are on it. Its image is
// optional; without one the radar marks those players "lower" on the main image.
const radarLevelSchema=z.object({
 name:z.string().trim().min(1).max(24).default('lower'),
 belowZ:z.number().finite(),
 image:radarImage.optional(),
}).strip();
// How the radar looks and behaves, for every map. Every field has a default, so an older file and a
// partial edit both load.
export const radarDisplaySchema=z.object({
 background:z.string().regex(/^(#[0-9a-fA-F]{6}|transparent|theme)$/,'background must be theme, transparent or #rrggbb').default('theme'),
 opacity:z.number().finite().min(0).max(1).default(0.91),
 autozoom:z.boolean().default(false),
 zIndicator:z.enum(['none','color','scale']).default('none'),
 advisories:z.boolean().default(true),
 // Off by default: on a small radar the numbers make the dots too big to see the map.
 slotNumbers:z.boolean().default(false),
 buyzones:z.boolean().default(true),
 splitLevels:z.boolean().default(true),
}).strip();
const radarMapSchema=z.object({
 posX:z.number().finite(),
 posY:z.number().finite(),
 scale:z.number().finite().gt(0,'scale must be greater than 0'),
 size:z.number().finite().gt(0).optional(),
 // '' means "use the default radars/<map>.png"; anything else must be a path this host serves.
 image:z.string().trim().max(260).optional().default('')
  .refine(value=>value===''||/^(uploads\/radars\/|radars\/)[\w.\- ]+$/.test(value),
   'image must be a file under radars/ or uploads/radars/'),
 // Floors below the main one. Missing means the built-in values for Nuke and Vertigo (src/radar.ts).
 levels:z.array(radarLevelSchema).max(4).optional(),
 // An overlay of the buy zones, shown during freeze time.
 buyzones:radarImage.optional(),
}).strip();
export const radarsSchema=z.object({
 overviewSize:z.number().finite().gt(0).optional().default(1024),
 maps:z.record(z.string().trim().min(1).max(64),radarMapSchema).optional().default(()=>({})),
 display:radarDisplaySchema.optional().default(()=>radarDisplaySchema.parse({})),
}).strip().default(()=>({overviewSize:1024,maps:{},display:radarDisplaySchema.parse({})}));
export type RadarsConfig=z.infer<typeof radarsSchema>;
export type RadarMapConfig=z.infer<typeof radarMapSchema>;
export const emptyRadars=():RadarsConfig=>({overviewSize:1024,maps:{},display:radarDisplaySchema.parse({})});
