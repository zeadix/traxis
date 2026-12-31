/**
 * A synthetic, registered street survey. +X forward, +Y left, +Z up, in metres.
 * The world is stationary and is sampled in base_link for each scan. This is
 * surface sampling, not a simulation of optics, occlusion or sensor noise.
 */
export const scanHz = 10;
export const lastScan = 30 * scanHz;
export const scanPeriodNs = 1e9 / scanHz;
const walkX = 56;
const tau = 2 * Math.PI;

export function streetState(index: number) {
  const t = index / scanHz;
  // Slow to a stop 8 m short of the crossing, yield, then pull away.
  // At 10 Hz travel is 480 mm per tick and the quadratic term is 6 mm.
  // Use integer millimetres so stationary returns and event distances agree exactly.
  const brake = Math.min(40, Math.max(0, index - 80));
  const start = Math.min(40, Math.max(0, index - 170));
  const speed = (4800 - 120 * brake + 120 * start)/1000;
  const x = (480 * Math.min(index,120) - 6 * brake**2 + 6 * start**2 + 480 * Math.max(0,index-210))/1000;
  const walker = Math.max(-6.7, Math.min(10.3, (t - 14) * 1.6));
  // The survey follows a straight line. While stopped, the driver turns
  // the wheel and centres it again before pulling away at 17 s.
  const steering = t>12 && t<16 ? 16*(1-Math.cos((t-12)*tau/4)) : 0;
  return {
    synthetic:true, scan:index, speed_mps:speed, speed_kph:speed*3.6, distance_m:x,
    steering_deg:steering, tire_angle_rad:steering*Math.PI/(180*14.8), gear:"D",
    brake_pct:t<8 || t>=17 ? 0 : t<12 ? 42 : 18,
    throttle_pct:t<8 || t>=21 ? 12 : t>=17 ? 45 : 0,
    crossing_x_m:walkX-x, pedestrian_y_m:walker, oncoming_x_m:72 + (24-t)*6 - x,
  };
}

export type StreetActor = {
  id:string; kind:"car"|"bus"|"pedestrian"; x:number; y:number; z:number; yaw:number;
  length:number; width:number; height:number; paint:number; phase:number; walking:boolean;
};

export function activeStreetActor(actor:StreetActor) {
  return actor.kind==="pedestrian" ? actor.x>=-16 && actor.x<=39 : actor.x>=-19 && actor.x<=68;
}

// One identity and centre for the synthetic camera, cloud and 3D detections.
export function streetActors(index:number):StreetActor[] {
  const state=streetState(index), t=index/scanHz, origin=state.distance_m;
  const actors:StreetActor[]=[];
  function vehicle(id:string,x:number,y:number,heading:number,paint:number,bus=false) {
    const height=bus ? 3.12 : 1.59;
    actors.push({id,x,y,z:height/2,kind:bus?"bus":"car",yaw:heading===1?0:Math.PI,
      length:bus?9.2:4.48,width:bus?2.38:1.86,height,paint,phase:0,walking:false});
  }
  function pedestrian(id:string,x:number,y:number,yaw:number,phase:number,walking:boolean) {
    actors.push({id,kind:"pedestrian",x,y,z:(y < -5.4 || y > 9 ? .18 : .02)+.85,yaw,
      length:.8,width:.6,height:1.7,paint:232,phase,walking});
  }
  vehicle("ego",0,0,1,180);
  vehicle("lead",12 + 5.7*t - origin,0,1,151);
  vehicle("express",6 + 6.2*t - origin,-3.6,1,148,true);
  vehicle("opposing",41 - t*5.6 - origin,3.6,-1,167);
  vehicle("taxi",69 - t*6.4 - origin,7.2,-1,137);
  vehicle("sedan",state.oncoming_x_m,3.6,-1,182);
  vehicle("transit",state.oncoming_x_m+14,7.2,-1,150,true);
  vehicle("compact",22 + 6.1*t - origin,-3.6,1,164);
  // Both trailing lanes stop at the crossing with the ego vehicle.
  vehicle("following",-12-1.3*Math.sin(origin/12),0,1,154);
  vehicle("adjacent",-4+4.7*Math.sin(origin/16),-3.6,1,165);
  pedestrian("crosswalk",state.crossing_x_m,state.pedestrian_y_m,Math.PI/2,t*6.7,state.pedestrian_y_m>-6.7 && state.pedestrian_y_m<10.3);
  pedestrian("walker-left",15+1.12*t-origin,10,0,t*5,true);
  pedestrian("walker-right",44-.85*t-origin,-6.2,Math.PI,t*4.6,true);
  pedestrian("walker-east",68+1.25*t-origin,-6.35,0,t*6,true);
  return actors;
}

// A stable seed per feature keeps parked objects fixed on backward seeks.
function noise(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 4294967296) - .5;
  };
}

export function cityScan(index: number): Float32Array {
  if (!Number.isInteger(index) || index < 0 || index > lastScan) throw new RangeError("Invalid scan index");
  const origin = streetState(index).distance_m;
  let data = new Float32Array(4 * 288000);
  let offset = 0;
  // Interleaved little-endian float32 x, y, z, relative reflectivity [0, 255].
  function point(x:number, y:number, z:number, intensity:number) {
    if (offset === data.length) {
      const larger = new Float32Array(data.length * 2);
      larger.set(data);
      data = larger;
    }
    data[offset++] = x;
    data[offset++] = y;
    data[offset++] = z;
    data[offset++] = intensity;
  }

  // Scan rings on asphalt. Paint is anchored to the road, not to the sensor.
  const rand = noise(9);
  for (let ring=0;ring<151;ring++) {
    const r = 2.52 + .095 * ring + .000018 * ring ** 3;
    const n = 620 + ring * 7;
    // Distant rings only intersect the forward part of the road.
    const span = r>19 ? Math.ceil(n * Math.asin(9.1/(r-.03))/tau) : Math.ceil(n/2);
    for (let i=-span;i<Math.min(n-span,span);i++) {
      const a = tau * (i + .38*rand())/n;
      const d = r + rand()*.041;
      const x = d * Math.cos(a), y = d * Math.sin(a);
      if (x < -15 || y < -5.4 || y > 9) continue;
      const s = x + origin;
      const stripe = Math.abs(s - walkX) < 1.9 && Math.abs(y - 1.8) < 7.1 && Math.cos(y*7.6) > -.1;
      const divider = Math.abs(Math.abs(y - 1.8) - .125) < .075;
      const lane = Math.abs(Math.abs(y - 1.8) - 3.6) < .095 && Math.cos(s * tau/6) > 0;
      const stop = (y < 1.8 && Math.abs(s-52)<.2) || (y>1.8 && Math.abs(s-60)<.2);
      const reflect = stripe || stop ? 201 : Math.abs(s-walkX)<4 ? 32 : divider ? 173 : lane ? 194 : 32;
      point(x, y, .021 + rand()*.025, reflect + rand()*9);
    }
  }

  // Strong paint returns from the registered passes fill the gaps between rings.
  for(let i=Math.floor((origin-15)*14);i<(origin+72)*14;i++) {
    const s = i/14, x = s-origin;
    if (Math.abs(s-walkX)<4) continue;
    for (const sign of [-1,1]) {
      point(x,1.8+sign*.125,.039,171);
      if (Math.cos(s*tau/6)>0) {
        point(x,1.8+sign*3.6,.04,195);
        point(x,1.8+sign*3.6+.052,.04,195);
      }
    }
  }

  function pole(x:number, y:number, from:number, to:number, radius:number, level:number) {
    for(let z=from;z<=to;z+=.055) for (let i=0;i<8;i++) {
      const angle = tau*i/8;
      point(x + radius*Math.cos(angle), y + radius*Math.sin(angle), z, level);
    }
  }
  for (const side of [-1,1]) {
    const edge = side * 7.2 + 1.8;
    const wall = edge + side * 5.1;
    // Kerbs and paths, with the same joints at every visit.
    for (let i=Math.floor((origin-16)*10);i<=(origin+72)*10;i++) {
      const x = i/10 - origin;
      for (let j=0;j<4;j++) point(x,edge,.05*j,114);
      for (let j=1;j<32;j++) point(x,edge+side*j*.16,.17,j%10===0 || i%20===0 ? 93 : 57);
      point(x, edge - side*.19, .041, 196);
    }
    // Recessed windows, lintels, columns, retail awnings and roof parapets.
    for (let block=-2;block<=11;block++) {
      const start = block*14 + side*3 - origin;
      if(start>78 || start+14 < -17) continue;
      const jitter = noise(199+block*13+side);
      const floors = 2 + Math.abs((block * 7 + side) % 4);
      const h = floors * 3 + 3.4;
      const y = wall + side * Math.abs(block % 3) * .46;
      // Distant facades form a lighter silhouette beyond the detailed street.
      const spacing = start > 46 ? 3 : 1;
      for(let j=0;j<93;j+=spacing) {
        const x = start + j*.14;
        for(let i=0;i<=h/.16;i+=spacing) {
          const z = .2+i*.16;
          const pillar = j%23 < 2;
          const sill = i%19 < 2;
          const glass = j%23>=4 && j%23<=19 && i%19>=5 && i%19<=15;
          if(glass && j%23!==11 && i%19!==13) continue;
          const relief = pillar ? .21 : sill ? .12 : glass ? -.14 : 0;
          point(x + jitter()*.049, y-side*relief, z+jitter()*.042, (pillar || sill ? 104 : glass ? 44 : 68)+jitter()*9);
        }
        for(let k=0;k<5;k++) point(x, y-side*(.3+k*.23), 3.23-k*.09, 116 - k*6);
        for(let k=0;k<3;k++) point(x, y-side*.2, h+k*.08,112);
      }
      if (spacing>1) continue;
      // Trees are made of small returns clustered around individual branches.
      const treeX = start + 10.6, treeY = edge + side*1.65;
      if (Math.abs(treeX+origin-walkX) > 3) {
        pole(treeX, treeY, .15, 3.6, .13, 86);
        for(let k=0;k<12;k++) {
          const angle = k*2.4;
          const dx = Math.cos(angle) * (1-k/14), dy = Math.sin(angle) * (1-k/14);
          for (let j=0;j<95;j++) {
            const a = jitter()*tau, v = jitter()*2, r = Math.sqrt(1-v*v)*(.76+jitter()*.46);
            point(treeX+dx+r*Math.cos(a), treeY+dy+r*Math.sin(a), 3.42+k*.15+v*.86, 81+jitter()*35);
          }
        }
      }
      const lamp = start + 2;
      pole(lamp,edge+side*.55,.2,5.6,.068,127);
      for(let j=0;j<42;j++) {
        const y = edge+side*(.55-j*.052);
        for(let k=-2;k<=2;k++) point(lamp+k*(j>26?.067:.02),y,5.6+.38*Math.sin(j/22),j>26?195:128);
      }
    }
  }

  function vehicle(x:number, y:number, heading:number, paint:number, bus=false) {
    const half = bus ? 4.6 : 2.24, width = bus ? 1.19 : .93;
    // A tapered bonnet, raked windscreens, separate window pillars and tyres.
    for(let j=0;j<=100;j++) {
      const u = (j/50-1)*half, px = x+heading*u;
      const taper = Math.max(0,Math.abs(u)/half-.84);
      const deck = bus ? 1.25 : .94 - taper*.9;
      const cabin = bus ? 1 : Math.max(0,Math.min(1,(1.57-Math.abs(u+.2))*1.53));
      const roof = deck + cabin * (bus ? 1.82 : .61);
      const w = width-taper*.95;
      const tyre = Math.abs(Math.abs(u)-half*.63);
      for (const side of [-1,1]) {
        for(let z=.23;z<roof;z+=.067) {
          if (tyre*tyre+(z-.35)**2<.14) continue;
          const above = Math.max(0,z-deck);
          const glass = above>.09 && z<roof-.095 && (bus ? j%14>1 : Math.abs(u+.2)>.084);
          point(px,y+side*(w-above*(bus ? .04 : .34)),z,glass ? 62 : paint);
        }
      }
      for (let k=-13;k<=13;k++) {
        const py = y+(w-cabin*.18)*k/13;
        const glass = !bus && cabin>0 && cabin<1 && Math.abs(k)<12;
        point(px,py,roof+.035*(1-(k/13)**2),glass ? 73 : paint+7);
      }
    }
    for(const end of [-1,1]) {
      for(let j=-14;j<=14;j++) for(let i=0;i<(bus?40:10);i++) {
        const light = Math.abs(j)>8 && i>=5 && i<=7;
        point(x+end*half,y+width*j/16,.21+i*.066,light?242:bus && i>14?68:paint);
      }
      for(const side of [-1,1]) for(let i=0;i<42;i++) for(let k=1;k<=6;k++) {
        const a = i*tau/42;
        point(x+end*half*.63+.056*k*Math.cos(a),y+side*width,.35+.056*k*Math.sin(a),k<4?124:28);
      }
    }
  }
  function pedestrian(x:number,y:number,angle:number,phase:number,walking:boolean) {
    const base = y < -5.4 || y > 9 ? .18 : .02;
    const stride = walking ? .29 * Math.sin(phase) : 0;
    const c = Math.cos(angle), s = Math.sin(angle);
    for(let i=0;i<46;i++) {
      const z = .037*i;
      const head = z>1.42, legs = z<.77;
      for(let j=0;j<16;j++) {
        const a = tau*j/16;
        const side = j<8 ? -1 : 1;
        const arm = !head && z>.82 && j%8<3;
        const u = (legs ? stride*side*(1-z/.77) : arm ? -stride*side*(1.42-z) : 0) +
          Math.cos(a)*(legs || arm ? .075 : .123);
        const v = legs||arm ? side*(arm ? .224 : .113)+.06*Math.sin(a*2) : Math.sin(a)*(head ? .117 : .19);
        point(x + c*u - s*v, y + s*u + c*v, base+z, legs ? 140 : head ? 174 : 232);
      }
    }
  }
  for (const actor of streetActors(index)) {
    if (!activeStreetActor(actor)) continue;
    const {kind, x, y, yaw, paint, phase, walking} = actor;
    if (kind==="pedestrian") pedestrian(x,y,yaw,phase,walking);
    else vehicle(x,y,yaw===0?1:-1,paint,kind==="bus");
  }
  return data.subarray(0,offset);
}
