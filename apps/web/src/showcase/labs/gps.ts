import type { ExtDataSource } from "../../extensions/extDataSource";

// Integrate the planned route in a local east/north plane at 10 Hz. The
// second arc is centred on t=23 s. Only simulated measurements lose fixes.
const rad = Math.PI/180;
const heading = (t:number) => 7 + 36*(1+Math.tanh((t-7)/1.5)) - 41*(1+Math.tanh((t-23)/1.6));
function wgs84(east:number,north:number) {
  return {latitude:31.224+north/111320, longitude:121.465+east/(111320*Math.cos(31.224*rad))};
}

export function addGps(ds:ExtDataSource) {
  let x=0,y=0;
  const plan=Array.from({length:301},(_,i)=>{
    const t=i/10;
    const point = {x,y,course:heading(t)};
    const a=rad*heading(t+.05);
    x+=1.2*Math.sin(a);
    y+=1.2*Math.cos(a);
    return point;
  });
  for (const [i,p] of plan.entries()) {
    const tick=i*100_000_000,t=i/10,ok=t<10||t>=16;
    const recovery=t>=16 ? Math.exp(-(t-16)/1.6) : 0;
    const offset=.45*Math.sin(t)+9*recovery+4*Math.exp(-(((t-23)/1.8)**2));
    const a=p.course*rad;
    const coord=wgs84(p.x+offset*Math.cos(a),p.y-offset*Math.sin(a));
    const cross = plan[300-i], lane=cross.course*rad;
    const altitude=17+2.3*Math.cos(t/4);
    const fix=ok ? {...coord,altitude,heading:p.course,speed:12,accuracy:.4+8*recovery,
      cross_track_m:offset,status:{status:recovery>.25 ? 0 : 2,service:1}} : {status:{status:-1,service:1}};
    ds.ingestJson("/fleet/alpha/gps/fix","sensor_msgs/msg/NavSatFix",tick,fix);
    // Simulated rack feedback from the bicycle model, independent of the
    // intermittent GPS. Compass heading increases clockwise, steering left is positive.
    const yawRate=(heading(t-.05)-heading(t+.05))*rad/.1;
    const tireAngle=Math.atan(2.8*yawRate/12);
    ds.ingestJson("/fleet/alpha/vehicle/state","traxis.demo.VehicleState",tick,{
      speed_kph:12*3.6,gear:"D",tire_angle_rad:tireAngle,steering_deg:tireAngle*14.8/rad,
    });
    ds.ingestJson("/fleet/alpha/route","traxis.demo.Route",tick,
      {...wgs84(p.x,p.y),altitude,heading:p.course,speed:12});
    ds.ingestJson("/fleet/bravo/gps/fix","traxis.demo.Position",tick,{
      ...wgs84(cross.x-4*Math.cos(lane),cross.y+4*Math.sin(lane)),
      heading:(cross.course+180)%360,speed:12,altitude:17+2.3*Math.cos((30-t)/4),
    });
  }
}
