import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DriveService } from './drive.service';
import { HotasService } from './hotas.service';

const KEYBOARD_TRAVEL_MS = 500;
const KEYBOARD_UPDATE_MS = 50;

@Component({selector:'app-root',imports:[FormsModule],templateUrl:'./app.html',styleUrls:['./app.css','./dashboard.css']})
export class App {
  readonly drive=inject(DriveService);
  readonly newestLogEntries=computed(()=>this.drive.log().slice().reverse());
  readonly hotas=inject(HotasService);
  readonly encoderSides=computed(()=>{
    const encoders=this.drive.telemetry()?.encoders;
    return [{name:'Izquierda',data:encoders?.left},{name:'Derecha',data:encoders?.right}];
  });
  readonly view=signal<'drive'|'joystick'>('drive');
  wheelColor(pwm:number|undefined){return pwm==null?'#425266':Math.abs(pwm)<1?'#425266':`hsl(${125-Math.abs(pwm)/255*125} 75% 53%)`;}
  changeView(view:'drive'|'joystick'){this.release();this.view.set(view);this.hotas.drivingView.set(view==='drive');}
  toggleConnection(){
    this.release('botón de encendido');
    if(this.drive.connectionOpen())this.drive.disconnect('botón de encendido');
    else this.drive.connect(this.url);
  }
  url='ws://192.168.100.50:81/';
  power=80;
  readonly arrows=signal<string[]>([]);
  private readonly arrowStartedAt = new Map<string, number>();
  private keyboardTimer?: ReturnType<typeof setInterval>;
  tuning={response:0,minimumPwm:20,rampStep:6};
  get exponent(){return this.tuning.response<0?1/3:this.tuning.response>0?3:1;}
  curve(value:number){return Math.pow(value,this.exponent);}
  get curvePoints(){return Array.from({length:101},(_,i)=>`${30+i*2.4},${180-this.curve(i/100)*150}`).join(' ');}
  tuningChanged(){
    this.release();
    const bound=(v:number,lo:number,hi:number,fallback:number)=>Number.isFinite(v)?Math.max(lo,Math.min(hi,v)):fallback;
    this.tuning={response:Math.round(bound(Number(this.tuning.response),-1,1,0)),minimumPwm:Math.round(bound(Number(this.tuning.minimumPwm),0,255,20)),rampStep:Math.round(bound(Number(this.tuning.rampStep),1,50,6))};
    this.drive.responseExponent=this.exponent;
    this.drive.setMotorTuning(this.tuning.minimumPwm,this.tuning.rampStep);
  }
  setTuning(field:keyof App['tuning'],value:number){
    this.tuning[field]=value;
    this.tuningChanged();
  }
  constructor(){
    window.addEventListener('blur',()=>this.release());
    window.addEventListener('keydown',e=>this.keyDown(e));
    window.addEventListener('keyup',e=>this.keyUp(e));
    document.addEventListener('focusin',e=>{if(this.editing(e.target))this.release();});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.release();});
    effect(()=>{if(this.drive.state()!=='Conectado')this.release();});
  }
  update(){
    if(this.arrows().length){
      const now = performance.now();
      const linear = this.keyboardAxis('ArrowUp', 'ArrowDown', now);
      const angular = this.keyboardAxis('ArrowLeft', 'ArrowRight', now);
      this.drive.setCommand(linear, angular, this.power);
    }
  }
  private keyboardAxis(positive: string, negative: string, now: number) {
    const positiveStart = this.arrowStartedAt.get(positive);
    const negativeStart = this.arrowStartedAt.get(negative);
    if ((positiveStart === undefined) === (negativeStart === undefined)) return 0;

    const elapsed = now - (positiveStart ?? negativeStart ?? now);
    const travel = Math.min(1, (elapsed + KEYBOARD_UPDATE_MS) / KEYBOARD_TRAVEL_MS);
    return positiveStart === undefined ? -travel : travel;
  }
  private clearKeyboard() {
    clearInterval(this.keyboardTimer);
    this.keyboardTimer = undefined;
    this.arrowStartedAt.clear();
    this.arrows.set([]);
    this.hotas.keyboardInUse.set(false);
  }
  private editing(target:EventTarget|null):boolean {
    return target instanceof HTMLElement &&
      !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .log-entries');
  }
  private keyDown(e:KeyboardEvent){
    if(e.key==='Escape'){
      e.preventDefault();
      this.release('tecla Escape');
      return;
    }
    if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key) || this.editing(e.target))return;
    e.preventDefault();
    if(this.view()!=='drive' || e.repeat || this.drive.state()!=='Conectado' || this.arrows().includes(e.key))return;
    if(!this.arrows().length){
      this.hotas.keyboardInUse.set(true);
      if(this.hotas.enabled())this.hotas.disarm();
    }
    this.arrowStartedAt.set(e.key, performance.now());
    this.arrows.update(keys=>[...keys,e.key]);this.update();this.drive.hold();
    this.keyboardTimer ??= setInterval(() => this.update(), KEYBOARD_UPDATE_MS);
  }
  private keyUp(e:KeyboardEvent){
    if(!this.arrows().includes(e.key))return;
    e.preventDefault();
    this.arrowStartedAt.delete(e.key);
    this.arrows.update(keys=>keys.filter(key=>key!==e.key));
    if(this.arrows().length)this.update();
    else {
      this.clearKeyboard();
      this.drive.stop();
    }
  }
  release(reason?: string){
    this.hotas.disarm();
    this.clearKeyboard();this.drive.stop(reason);
  }
}




