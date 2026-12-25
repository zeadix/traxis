import { zipStore, sha256Hex } from '../tools/xvext.mjs';
import { MODEL_PACK_LIMIT, parseModelSpecs } from '../apps/web/src/extensions/modelManifest.ts';

// The host creates geometry on selection. All dimensions (L × W × H) are in metres.
// Versions are immutable: change the version of each modified package individually.
const definitions = [
  ['road','1.0.0',[
    ['patrol-suv','Patrol SUV','巡逻越野车','car','suv','patrol',[4.8,1.96,1.9],'#326CAB'],
  ]],
  ['freight','1.0.0',[
    ['freight-truck','Box truck','厢式货车','car','truck','cargo',[9.6,2.5,3.75],'#E66630'],
  ]],
  ['moto','1.0.0',[
    ['circuit-bike','Racing motorcycle','赛道摩托车','car','motorcycle','racing',[2.08,0.72,1.14],'#DC4335'],
  ]],
  ['ground','1.0.0',[
    ['parcel-carrier','Delivery robot','配送机器人','robot','wheeled','cargo',[1.2,0.78,0.86],'#159A96'],
  ]],
  ['legged','1.0.0',[
    ['rescue-dog','Search and rescue quadruped','搜救四足机器人','robot','quadruped','rescue',[1.03,0.54,0.72],'#F27E20'],
  ]],
  ['arm','1.0.0',[
    ['factory-arm','Industrial manipulator','工业搬运机械臂','arm','arm','industrial',[1.4,0.52,1.68],'#D99716'],
  ]],
  ['aircraft','1.0.0',[
    ['survey-quad','Survey quadrotor','测绘四旋翼','air','quad','survey',[1.28,1.28,0.52],'#307CCA'],
    ['survey-plane','Survey plane','测绘固定翼','air','plane','survey',[2.1,3.5,0.7],'#D77341'],
  ]],
  ['marine','1.0.0',[
    ['rescue-launch','Rescue boat','救援快艇','marine','boat','rescue',[6.4,2.45,2.2],'#E75D25'],
  ]],
  ['underwater','1.0.0',[
    ['inspection-rov','Inspection ROV','水下巡检机器人','marine','rov','industrial',[0.75,0.55,0.48],'#F4B51E'],
  ]],
  ['sensor','1.0.0',[
    ['survey-lidar','Survey LiDAR','测绘激光雷达','sensor','sensor','survey',[0.28,0.2,0.26],'#137EAC'],
  ]],
  ['site','1.0.0',[
    ['transport-crate','Industrial crate','工业运输箱','environment','crate','industrial',[1.2,0.9,0.85],'#997953'],
  ]],
];

export function modelPackages() {
  return definitions.map(([key,version,parts]) => {
    const models = parseModelSpecs(parts.map(([id,name,zh,category,shape,kit,size,color]) => ({id,name,zh,category,shape,kit,size,color})));
    const name = 'traxis-model-'+key;
    const title = models.map(m=>m.name).join(' + ');
    const description = models.map(m=>m.size.join(' × ')+' m').join(' · ');
    const manifest = {
      name,version,engines:'^3.0.0',displayName:title,description,license:'MIT',author:'Traxis',
      permissions:[],contributes:{models},
    };
    // Empty placeholder for CLI archive validation. No script or network permission.
    const bytes = zipStore([['manifest.json',Buffer.from(JSON.stringify(manifest))],['main.js',Buffer.alloc(0)]]);
    if (bytes.length > MODEL_PACK_LIMIT) throw Error('Oversized '+name);
    return {manifest,bytes,sha256:sha256Hex(bytes)};
  });
}
