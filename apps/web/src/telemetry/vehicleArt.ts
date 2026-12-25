import type { VehicleModel } from "./appearance";
import { tmDrawCar } from "./illustrations";
import type { CarState } from "./illustrations";

type Paint = string | CanvasGradient;
// Wheel centres in the 456 × 800 illustration, shared with the signal leaders.
const axles = {
  sedan: [160, 171, 643],
  sport: [166, 177, 635],
  suv: [165, 171, 641],
  mpv: [155, 171, 641],
  bus: [116, 184, 626],
  truck: [134, 153, 633],
} as const;
const trim = "#152135", steel = "#8196b2", light = "#ecf9ff", amber = "#ffad16";
// Only literal artwork paths go in this cache. All moving parts use canvas transforms.
const paths = new Map<string, Path2D>();
function shape(d: string) {
  let path = paths.get(d);
  if (!path) {
    path = new Path2D(d);
    paths.set(d, path);
  }
  return path;
}

// Same 456 × 800 drawing area and front-facing orientation as the original sedan.
export function drawVehicle(
  ctx: CanvasRenderingContext2D, w: number, h: number, s: CarState, dark: boolean, model: VehicleModel,
) {
  const scale = Math.min(w / 456, h / 800);
  if (!(scale > 0)) return;
  ctx.save();
  if (model === "sedan") {
    tmDrawCar(ctx, w, h, s, dark);
  } else {
    ctx.translate(w / 2, (h - 800 * scale) / 2);
    ctx.scale(scale, scale);
    ctx.lineCap = ctx.lineJoin = "round";
    const art = new VehicleArt(ctx, s, dark);
    switch (model) {
      case "sport": art.sport(); break;
      case "mpv": case "suv": art.wagon(model); break;
      case "bus": art.bus(); break;
      case "truck": art.truck(); break;
      case "motorcycle": art.motorcycle(); break;
    }
  }
  ctx.restore();
  if (model === "motorcycle") return;
  const [x, front, rear] = axles[model];
  return { x: (x + 19) * scale, front: h / 2 + (front - 400) * scale, rear: h / 2 + (rear - 400) * scale };
}

class VehicleArt {
  private readonly angle: number;
  private readonly edge: string;
  private readonly glass: CanvasGradient;

  constructor(private p: CanvasRenderingContext2D, private s: CarState, private dark: boolean) {
    this.angle = Number.isFinite(s.tire)?-Math.max(-50, Math.min(50, s.tire)) * Math.PI / 180:0;
    this.edge = dark ? "#b8cbe3" : "#4b607d";
    this.glass = p.createLinearGradient(-114, 160, 115, 611);
    for (const [i, color] of [trim, "#47698b", "#263d58", "#152537", "#3c5c78", trim].entries()) {
      this.glass.addColorStop(i / 5, color);
    }
  }

  private paint(halfWidth: number, low: string, mid: string, high: string) {
    const g = this.p.createLinearGradient(-halfWidth, 0, halfWidth, 0);
    g.addColorStop(0, low);
    g.addColorStop(.07, high);
    g.addColorStop(.17, mid);
    g.addColorStop(.4, high);
    g.addColorStop(.81, mid);
    g.addColorStop(.925, high);
    g.addColorStop(1, low);
    return g;
  }

  private fill(d: string, color: Paint, edge?: string, width = 3) {
    this.p.fillStyle = color;
    this.p.fill(shape(d));
    if (edge) this.line(d, edge, width);
  }

  private line(d: string, color: Paint, width: number) {
    this.p.lineWidth = width;
    this.p.strokeStyle = color;
    this.p.stroke(shape(d));
  }

  private shadow(d: string) {
    const c = this.dark ? "rgba(0,0,0,.3)" : "rgba(26,50,81,.1)";
    this.p.save();
    this.p.translate(1, 5);
    this.fill(d, c, c, 18);
    this.line(d, c, 8);
    this.p.restore();
  }

  private sides(draw: (signal: boolean) => void) {
    for (const sign of [-1, 1]) {
      this.p.save();
      this.p.scale(sign, 1);
      draw(this.s.turn === (sign < 0 ? "L" : "R"));
      this.p.restore();
    }
  }

  private tire(x: number, y: number, front: boolean, width = 1, length = 1) {
    const p = this.p;
    p.save();
    p.translate(x, y);
    if (front) p.rotate(this.angle);
    p.scale(width, length);
    this.fill("M-19 -39 Q-19 -51 -9 -51 H9 Q19 -51 19 -39 V39 Q19 51 9 51 H-9 Q-19 51 -19 39Z",
      "#121b29", this.edge, 2);
    this.line("M-12 -42V42 M12 -42V42", "#435166", 3);
    this.line("M-17 -33L0 -28L17 -33 M-17 -12L0 -7L17 -12 M-17 9L0 14L17 9 M-17 30L0 35L17 30", "#273446", 3);
    p.restore();
  }

  private wheels(x: number, front: number, rear: number, heavy = false) {
    for (const sign of [-1, 1]) {
      this.tire(sign * x, front, true, heavy ? .83 : 1);
      this.tire(sign * x, rear, false, heavy ? .83 : 1);
    }
  }

  private lamp(d: string, signal: boolean) {
    this.line(d, trim, 17);
    this.line(d, signal ? amber : "#8bcffa", 11);
    this.line(d, signal ? "#fff0b4" : "#ffffff", 5);
  }

  private brake(d: string) {
    const braking = this.s.brake > 1;
    this.line(d, trim, 18);
    this.line(d, braking ? "#ff243c" : "#b63044", braking ? 14 : 8);
    if (braking) this.line(d, "#ffd4bd", 4);
  }

  private mirror(y: number, signal: boolean) {
    this.p.translate(0, y);
    this.fill("M143 4 L170 -12 Q196 -23 204 1 L205 10 L176 12 L147 22Z", trim, this.edge);
    this.fill("M166 -4 Q194 -26 202 3 L185 5Z", signal ? amber : steel);
    this.line("M174 -7 Q190 -16 199 -1", signal ? amber : light, signal ? 8 : 3);
    this.p.translate(0, -y);
  }

  private door(y: number, scale = 1) {
    if (!this.s.door) return;
    this.p.save();
    this.p.translate(0, y);
    this.p.scale(scale, scale);
    this.fill("M-154 0L-140 21V148L-155 153Z", trim, steel, 2);
    this.fill("M-154 0 Q-199 58 -222 142L-205 149L-145 12Z", amber, "#9f5316");
    this.line("M-157 6Q-193 65 -216 139", "#ffebac", 4);
    this.line("M-204 112L-211 132", "#9f5316", 5);
    this.p.restore();
  }

  sport() {
    const red = this.paint(172, "#7b1929", "#d82d37", "#ff7663");
    const body = "M0 16 Q102 16 140 59 Q168 89 169 138 L161 222 Q145 369 156 507 L173 590 L169 724 Q159 771 129 775 Q0 795 -129 775 Q-159 771 -169 724 L-173 590 L-156 507 Q-145 369 -161 222 L-169 138 Q-168 89 -140 59 Q-102 16 0 16Z";
    this.shadow(body);
    this.wheels(...axles.sport);
    this.fill(body, red, this.edge);
    this.line("M-129 59Q0 -12 129 59", "#771624", 9);
    this.fill("M-92 61 Q0 27 92 61 L118 209 Q0 169 -118 209Z", red, "#ac2535");
    this.fill("M-144 237 Q-139 206 -56 196 Q0 185 56 196 Q139 206 144 237 L134 474 L108 651 Q0 675 -108 651 L-134 474Z", this.glass, trim, 6);
    this.fill("M-136 239 Q-103 204 0 204 L-95 348Z M-69 341L24 204L50 209L-34 336Z", "#add4f52b");
    this.fill("M-97 354 Q0 313 97 354 L110 473 L126 618 L92 502 Q0 522 -92 502 L-126 618 L-110 473Z", red, "#9b2330");
    this.line("M-96 358Q0 319 96 358", "#ffc7aa", 4);
    this.sides(signal => {
      this.fill("M42 87L76 90L89 159L64 132Z M143 413L148 529L127 562Z", trim);
      this.fill("M109 124Q154 190 145 237L128 216Z M126 633L148 543L155 601Z", "#78193170");
      this.line("M81 93L96 167 M114 355L139 253 M117 494L125 581", "#ffc2a5", 4);
      this.line("M114 123Q136 167 133 208M149 535L134 598", "#ffd5b6", 3);
      this.lamp("M99 70L134 91L151 141", signal);
      this.brake("M18 697L126 689L149 659");
      if (signal) this.line("M125 689L149 659", amber, 12);
      this.line("M86 752L131 750", trim, 14);
      this.line("M86 752L131 750", steel, 5);
    });
    this.fill("M-174 709 Q0 729 174 709 V735 Q0 754 -174 735Z", trim, this.edge);
    this.line("M-167 716Q0 735 167 716", steel, 4);
    this.door(310);
    this.sides(signal => this.mirror(324, signal));
  }

  wagon(model: "suv" | "mpv") {
    const suv = model === "suv";
    const shell = suv ? this.paint(165, "#23443f", "#49827a", "#a1ccc0") : this.paint(160, "#364b78", "#668dca", "#b2d2fb");
    const body = suv
      ? "M-121 19H121L161 52L168 123L159 229V572L168 590V690L161 699V722L131 757H-131L-161 722V699L-168 690V590L-159 572V229L-168 123L-161 52Z"
      : "M0 15 Q139 15 150 77 Q160 124 157 266 L157 706 Q157 771 128 779 Q0 795 -128 779 Q-157 771 -157 706 L-157 266 Q-160 124 -150 77 Q-139 15 0 15Z";
    this.shadow(body);
    const [x, front, rear] = axles[model];
    this.wheels(x, front, rear);
    this.fill(body, shell, this.edge);
    this.line("M-84 37Q0 21 84 37", trim, 15);
    this.line("M-76 34Q0 22 76 34", steel, 4);
    this.fill(suv
      ? "M-137 185 Q0 154 137 185 V717 Q0 730 -137 717Z"
      : "M-138 128 Q0 69 138 128 L137 732 Q0 776 -137 732Z", this.glass, trim, 5);
    this.fill(suv ? "M-134 189L-35 176L-94 262H-113Z" : "M-134 131Q-98 109 -6 106L-104 245Z", "#bbddff33");
    this.fill("M-118 259 Q0 230 118 259 L124 669 Q0 695 -124 669Z", shell, trim);
    this.line("M-112 264Q0 236 112 264 M-117 662Q0 687 117 662", "#d9f2ff", 4);
    if (suv) {
      this.fill("M-93 295H93V429H-93Z", this.glass, trim, 5);
      this.line("M-78 466V628M-39 466V628M0 466V628M39 466V628M78 466V628", "#36675f", 7);
      this.fill("M-69 725 Q-69 716 -51 716 H51 Q69 716 69 725 V778 Q69 788 51 788H-51 Q-69 788 -69 778Z", trim, steel, 4);
      this.line("M-55 731H55 M-55 774H55", "#49566a", 6);
    } else {
      this.fill("M-99 298Q0 276 99 298V418H-99Z M-99 437H99V633Q0 649 -99 633Z", this.glass, trim, 5);
      this.fill("M-94 302L-22 294L-94 408Z M-94 444H26L-90 630H-94Z", "#bad9fe29");
      this.line("M-111 733Q0 766 111 733", steel, 4);
    }
    this.sides(signal => {
      this.lamp(suv ? "M94 39L130 47L143 65" : "M88 50L127 62L141 90", signal);
      this.line(suv ? "M80 55L99 167" : "M86 49L105 105", light, 3);
      this.line("M121 400H139 M121 571H139", trim, 9);
      this.line("M148 359V383 M148 421V445", trim, 5);
      if (suv) {
        this.line("M113 285V643 M159 268V542", trim, 14);
        this.line("M113 312V612 M159 280V532", steel, 6);
      } else {
        this.line("M145 414V615", "#38567d", 4);
        this.line("M142 413V615", light, 2);
      }
      this.brake(suv ? "M86 733H134L148 706" : "M9 760L119 747Q146 745 146 685");
      if (signal) this.line(suv ? "M134 733L148 706" : "M146 686V717", amber, 12);
    });
    this.door(239);
    this.sides(signal => this.mirror(suv ? 212 : 187, signal));
  }

  bus() {
    const white = this.paint(110, steel, "#c5d7e5", "#f3faff");
    const body = "M-118 48Q-118 15 -90 15H90Q118 15 118 48V753Q118 785 90 785H-90Q-118 785 -118 753Z";
    this.shadow(body);
    this.wheels(...axles.bus, true);
    this.fill(body, "#148ba6", this.edge);
    this.fill("M-106 51Q0 30 106 51V750Q0 771 -106 750Z", this.glass, trim);
    this.fill("M-101 55L-8 45L-61 112H-101Z", "#a6d9fc35");
    this.fill("M-88 118Q0 101 88 118V716Q0 742 -88 716Z", white, "#2a9fb6", 8);
    this.fill("M-55 139H55V193H-55Z M-55 618H55V672H-55Z", "#bbccda", steel, 4);
    this.line("M-48 146H48 M-48 625H48", light, 6);
    this.fill("M-75 249L-60 229H60L75 249V536L60 555H-60L-75 536Z", white, steel, 5);
    this.p.save();
    this.p.translate(0, 294);
    for (let i = 0; i < 2; i++) {
      this.fill("M-47 0A47 47 0 1 1 47 0A47 47 0 1 1 -47 0Z", trim, steel, 7);
      for (let j = 0; j < 8; j++) {
        this.fill("M0 -6Q-9 -20 -3 -41Q9 -41 17 -37L5 -6Z", "#647991");
        this.p.rotate(Math.PI / 4);
      }
      this.line("M-2 0H2", light, 12);
      this.p.translate(0, 126);
    }
    this.p.restore();
    this.p.fillStyle = "#526c88";
    for (let i = 0; i < 5; i++) this.p.fillRect(-52, 483 + 10 * i, 104, 5);
    this.sides(signal => {
      this.lamp("M72 28L99 30", signal);
      this.line("M85 184H109M85 283H109M85 382H109M85 481H109M85 580H109M85 679H109", "#478da3", 10);
      this.line("M76 143V689", light, 4);
      this.brake("M65 769H100");
      if (signal) this.line("M109 714V742", amber, 11);
    });
    this.door(60, 0.75);
    this.sides(() => {
      this.line("M107 81L143 33V19", this.dark ? steel : trim, 11);
      this.line("M145 19V53", steel, 14);
    });
  }

  truck() {
    const cab = this.paint(131, "#8e4014", "#e67522", "#ffc26c");
    const box = this.paint(137, steel, "#ccd9e9", "#f8fcff");
    const body = "M-131 38L-108 15H108L131 38V222H-131Z M-138 266H138V773H-138Z";
    this.shadow(body);
    this.fill("M-87 105H87V777H-87Z", trim, this.edge);
    this.line("M-68 217V264M68 217V264", steel, 10);
    this.wheels(...axles.truck, true);
    this.fill("M-131 38L-108 15H108L131 38V222H-131Z", cab, this.edge);
    this.fill("M-119 51Q0 36 119 51V195H-119Z", this.glass, trim);
    this.fill("M-116 54L7 47L-47 104H-116Z", "#9ed4fc44");
    this.fill("M-102 104Q0 87 102 104V211H-102Z", cab, "#87431a");
    this.line("M-92 112Q0 96 92 112", "#ffe3c7", 4);
    this.fill("M-110 166H110L121 217H-121Z", cab, "#914120", 4);
    this.fill("M-138 266H138V773H-138Z", box, this.edge);
    this.line("M-116 272H116 M-119 765H119", steel, 8);
    this.p.fillStyle = "#9eb1c8";
    for (let i = 0; i < 11; i++) this.p.fillRect(-105 + i * 21, 289, 5, 461);
    this.sides(signal => {
      this.lamp("M82 30L105 32L116 45", signal);
      this.line("M122 291V749", light, 5);
      this.line("M38 766H104", trim, 8);
      this.brake("M70 781H114");
      if (signal) this.line("M119 781H137", amber, 11);
    });
    this.door(78, 0.84);
    this.sides(() => {
      this.line("M122 67L157 55V82", this.dark ? steel : trim, 11);
      this.line("M159 50V82", steel, 16);
    });
  }

  motorcycle() {
    const blue = this.paint(85, "#113885", "#246be6", "#8bc8ff");
    const chrome = this.paint(100, "#415979", "#98b1cc", light);
    const frame = this.dark ? "#8ca0b7" : trim;
    const body = "M-57 240L-92 316V431L-59 563L-46 699H46L59 563L92 431V316L57 240Z";
    this.shadow(body);
    this.tire(0, 677, false, 2.3, 2.1);
    this.fill(body, trim, this.edge);
    this.sides(() => {
      this.line("M43 371L88 417L81 563L39 625", chrome, 22);
      this.line("M55 470L122 498M49 583L105 605", frame, 15);
      this.line("M89 479L121 492M84 591L105 599", this.dark ? light : steel, 6);
      this.fill("M61 331H103L108 421L61 453Z", "#4f627f", trim, 5);
      this.line("M67 344H102 M67 365H102 M67 386H102 M67 407H102", steel, 8);
      this.line("M39 663L90 681", frame, 10);
    });
    this.fill("M83 524L108 528L99 680L60 693L63 571Z", chrome, frame, 5);
    this.line("M75 677L92 671", trim, 12);
    this.sides(signal => {
      this.line("M78 678L95 684", trim, 18);
      this.line("M78 678L95 684", signal ? amber : "#b2632a", 13);
    });
    this.fill("M-48 463 Q0 423 48 463 L60 602 L32 711 Q0 734 -32 711 L-60 602Z", blue, trim, 5);
    this.fill("M-48 393Q0 443 48 393L37 467L51 560L32 626Q0 649 -32 626L-51 560L-37 467Z", "#202c41", "#536684", 5);
    this.line("M-38 530Q0 569 38 530", "#6b7c98", 6);
    this.brake("M-37 680Q0 706 37 680");
    this.fill("M0 218Q88 231 81 322L53 406Q0 461 -53 406L-81 322Q-88 231 0 218Z", blue, trim, 6);
    this.line("M-53 273Q-73 300 -48 361M53 273Q73 300 48 361", "#addfff", 6);
    this.line("M-2 318H2", trim, 39);
    this.line("M-2 318H2", light, 25);

    // Pivot the fork, mirrors, bars and front wheel as one assembly.
    this.p.translate(0, 211);
    this.p.rotate(this.angle);
    this.tire(0, -103, false, 1.78, 1.79);
    this.fill("M-38 -54Q-33 -158 0 -153Q33 -158 38 -54L24 -10H-24Z", blue, trim, 5);
    this.sides(signal => {
      this.line("M30 -69L36 1", steel, 14);
      this.line("M31 -48L80 -67", frame, 10);
      this.line("M69 -63L85 -69", signal ? amber : "#ad662f", 14);
      this.line("M18 -7L118 34L178 35", frame, 24);
      this.line("M18 -7L118 34", steel, 11);
      this.line("M120 33L172 34", "#384860", 16);
      this.line("M107 25L159 -37", frame, 9);
      this.fill("M137 -44Q165 -80 195 -55L198 -31L164 -23Z", "#557494", frame, 6);
      this.line("M159 -54L176 -56", "#b8d6f5", 5);
      this.line("M110 13L176 10", steel, 7);
    });
    this.fill("M-52 -73Q0 -123 52 -73L42 -16Q0 23 -42 -16Z", this.glass, frame, 5);
    this.lamp("M-40 -73Q0 -103 40 -73", false);
    this.line("M-21 -19H21", steel, 21);
    this.line("M-18 -19H18", trim, 12);
  }
}
