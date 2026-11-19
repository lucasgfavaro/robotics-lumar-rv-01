import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DriveService } from './drive.service';
import { HotasService } from './hotas.service';
@Component({selector:'app-root',imports:[FormsModule],templateUrl:'./app.html',styleUrl:'./app.css'})
export class App {
  readonly drive=inject(DriveService);
  readonly hotas=inject(HotasService);
  readonly encoderSides=computed(()=>{
    const encoders=this.drive.telemetry()?.encoders;
    return [{name:'Izquierda',data:encoders?.left},{name:'Derecha',data:encoders?.right}];
  });
  readonly view=signal<'drive'|'joystick'>('drive');
  readonly expert=signal(false);
  readonly inputLinear=()=>this.hotas.enabled()?this.hotas.linear():this.arrows().length?Number(this.arrows().includes('ArrowUp'))-Number(this.arrows().includes('ArrowDown')):this.pressing()?Number(this.linear):0;
  readonly inputAngular=()=>this.hotas.enabled()?this.hotas.angular():this.arrows().length?Number(this.arrows().includes('ArrowLeft'))-Number(this.arrows().includes('ArrowRight')):this.pressing()?Number(this.angular):0;
  intensity(value:number){return Math.min(100,Math.abs(value)*100);}
  wheelColor(pwm:number|undefined){return pwm==null?'#425266':Math.abs(pwm)<1?'#425266':`hsl(${125-Math.abs(pwm)/255*125} 75% 53%)`;}
  changeView(view:'drive'|'joystick'){this.release();this.view.set(view);}
  changeMode(){this.release();this.expert.update(value=>!value);}
  url='ws://192.168.100.50:81/';
  linear=1; angular=0; power=80;
  readonly pressing=signal(false);
  readonly arrows=signal<string[]>([]);
  private pointer:number|null=null;
  tuning={response:0,minimumPwm:48,rampStep:6};
  profileName='Mi ajuste';
  profiles: {name:string;response:number;minimumPwm:number;rampStep:number}[]=[];
  profileMessage='';
  previewInput=0.2;
  get exponent(){return Math.pow(3,this.tuning.response);}
  curve(value:number){return Math.pow(value,this.exponent);}
  get curvePoints(){return Array.from({length:101},(_,i)=>`${30+i*2.4},${180-this.curve(i/100)*150}`).join(' ');}
  get responseLabel(){return this.tuning.response<0?'Reactiva':this.tuning.response>0?'Progresiva':'Lineal';}
  tuningChanged(){
    this.release();
    const bound=(v:number,lo:number,hi:number,fallback:number)=>Number.isFinite(v)?Math.max(lo,Math.min(hi,v)):fallback;
    this.tuning={response:bound(Number(this.tuning.response),-1,1,0),minimumPwm:Math.round(bound(Number(this.tuning.minimumPwm),0,255,48)),rampStep:Math.round(bound(Number(this.tuning.rampStep),1,50,6))};
    this.drive.responseExponent=this.exponent;
    this.profileMessage='Ajuste editado. Guardá el perfil para conservarlo.';
  }
  saveProfile(){
    const name=this.profileName.trim().slice(0,40);if(!name){this.profileMessage='Ingresá un nombre.';return;}
    this.tuningChanged();
    const next=[...this.profiles.filter(p=>p.name!==name),{name,...this.tuning}].slice(-100);
    try{window.localStorage.setItem('lumar.driveProfiles.v1',JSON.stringify(next));this.profiles=next;this.profileMessage='Perfil guardado en este navegador.';}
    catch{this.profileMessage='No se pudo guardar en este navegador.';}
  }
  loadProfile(name:string){
    const p=this.profiles.find(p=>p.name===name);if(!p)return;
    this.profileName=name;this.tuning={response:p.response,minimumPwm:p.minimumPwm,rampStep:p.rampStep};this.tuningChanged();
    this.profileMessage='Perfil cargado. Volvé a habilitar la conducción para mover.';
  }
  resetTuning(){this.tuning={response:0,minimumPwm:48,rampStep:6};this.tuningChanged();}
  constructor(){
    try{
      const saved=JSON.parse(window.localStorage.getItem('lumar.driveProfiles.v1')??'[]');
      if(Array.isArray(saved))this.profiles=saved.filter(p=>p && typeof p.name==='string' && p.name.trim() && p.name.length<=40 && Number.isFinite(p.response) && p.response>=-1 && p.response<=1 && Number.isInteger(p.minimumPwm) && p.minimumPwm>=0 && p.minimumPwm<=255 && Number.isInteger(p.rampStep) && p.rampStep>=1 && p.rampStep<=50).filter((p,i,all)=>all.findIndex(q=>q.name===p.name)===i).slice(0,100);
    }catch{this.profileMessage='No se pudieron leer los perfiles guardados.';}
    window.addEventListener('blur',()=>this.release());
    window.addEventListener('pointerup',()=>this.releasePointer());
    window.addEventListener('keydown',e=>this.keyDown(e));
    window.addEventListener('keyup',e=>this.keyUp(e));
    document.addEventListener('focusin',e=>{if(this.editing(e.target))this.release();});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.release();});
    effect(()=>{if(this.drive.state()!=='Conectado')this.release();});
  }
  update(){
    if(this.hotas.enabled())return;
    const keys=this.arrows();
    if(keys.length){
      this.drive.setCommand(Number(keys.includes('ArrowUp'))-Number(keys.includes('ArrowDown')),
        Number(keys.includes('ArrowLeft'))-Number(keys.includes('ArrowRight')),this.power);
    }else this.drive.setCommand(this.linear,this.angular,this.power);
  }
  private editing(target:EventTarget|null):boolean {
    return target instanceof HTMLElement &&
      !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
  }
  private keyDown(e:KeyboardEvent){
    if(e.key==='Escape'){e.preventDefault();this.release();return;}
    if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key) || this.editing(e.target))return;
    e.preventDefault();
    if(this.view()!=='drive' || e.repeat || this.hotas.enabled() || this.drive.state()!=='Conectado' || this.pointer!==null || this.arrows().includes(e.key))return;
    this.arrows.update(keys=>[...keys,e.key]);this.update();this.drive.hold();
  }
  private keyUp(e:KeyboardEvent){
    if(!this.arrows().includes(e.key))return;
    e.preventDefault();this.arrows.update(keys=>keys.filter(key=>key!==e.key));
    if(this.arrows().length)this.update();else this.drive.stop();
  }
  releasePointer(){if(this.pointer!==null)this.release();}
  press(e:PointerEvent){
    if(this.hotas.enabled() || this.pointer!==null || this.arrows().length || e.button!==0)return;
    e.preventDefault();this.pointer=e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.update();this.pressing.set(true);this.drive.hold();
  }
  release(){
    this.hotas.disarm();
    this.pointer=null;this.pressing.set(false);this.arrows.set([]);this.drive.stop();
  }
  armHotas(){this.release();this.hotas.arm();}
  preset(linear:number,angular:number){this.linear=linear;this.angular=angular;this.update();}
}




