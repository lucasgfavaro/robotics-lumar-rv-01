import { Injectable, signal } from '@angular/core';

const STATUS_STOP_TIMEOUT_MS = 600;
const STATUS_DISCONNECT_TIMEOUT_MS = 3000;
const LOG_KEY = 'lumar-drive-log-v1';
const LOG_ENABLED_KEY = 'lumar-drive-log-enabled';
const LOG_LIMIT = 400;

interface DriveLogEntry { at: string; event: string; detail: object; }

function loadLog(): DriveLogEntry[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]');
    return Array.isArray(entries) ? entries.slice(-LOG_LIMIT) : [];
  } catch {
    return [];
  }
}

function loadLoggingEnabled(): boolean {
  try { return localStorage.getItem(LOG_ENABLED_KEY) !== 'false'; }
  catch { return true; }
}

export interface DriveCommand { type: 'drive'; linear: number; angular: number; power: number; seq: number; referencePwm: number; rampStep: number; }
export interface EncoderSide { valid:boolean; ageMs?:number; miniUptimeMs?:number; m1Ticks?:number; m2Ticks?:number; m1Pps?:number|null; m2Pps?:number|null; }
export interface RoverStatus { type: 'status'; active: boolean; left: number; right: number; leftPresent: boolean; rightPresent: boolean; uptimeMs?:number; controller?:number; tuningVersion?:number; tuningReady?:boolean; referencePwm?:number; rampStep?:number; encoders?:{left:EncoderSide;right:EncoderSide}; }
@Injectable({providedIn:'root'})
export class DriveService {
  readonly state=signal('Desconectado');
  readonly connectionOpen = signal(false);
  readonly telemetry=signal<RoverStatus|null>(null);
  readonly lastSent=signal<DriveCommand|null>(null);
  readonly log=signal<DriveLogEntry[]>(loadLog());
  private readonly logging = signal(loadLoggingEnabled());
  readonly loggingEnabled = () => this.logging();
  private lastSample=0;
  private captureUntil=0;
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setInterval>;
  private seq=0;
  private held=false;
  private inputDeadline?:number;
  private lastStatus=0;
  private pendingSince=0;
  private hasStatus=false;
  private command={linear:0,angular:0,power:80};
  private motorTuning={referencePwm:20,rampStep:6};
  constructor() {
    window.addEventListener('blur',()=>this.stop('ventana sin foco'));
    window.addEventListener('pagehide',()=>this.disconnect('salida de la página'));
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.stop('página oculta');});
  }
  private record(event: string, detail: object = {}) {
    if (!this.logging()) return;
    const entries = [...this.log(), {at: new Date(Date.now()).toISOString(), event, detail}].slice(-LOG_LIMIT);
    this.log.set(entries);
    try { localStorage.setItem(LOG_KEY, JSON.stringify(entries)); } catch { /* El registro sigue disponible en memoria. */ }
  }
  setLoggingEnabled(enabled: boolean) {
    this.logging.set(enabled);
    try { localStorage.setItem(LOG_ENABLED_KEY, String(enabled)); } catch { /* La preferencia sigue activa en esta sesión. */ }
  }
  downloadLog() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.log(), null, 2)], {type:'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lumar-diagnostico.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  connect(url:string) {
    this.disconnect(); this.state.set('Conectando');
    this.record('conexión solicitada');
    try { this.socket=new WebSocket(url); } catch {this.record('URL inválida');this.state.set('URL inválida');return;}
    this.connectionOpen.set(true);
    const socket=this.socket;
    socket.onopen=()=>{
      if(this.socket!==socket)return;
      this.record('WebSocket abierto');
      this.seq=0;this.held=false;this.hasStatus=false;this.lastStatus=Date.now();this.state.set('Esperando estado');this.send();
      this.timer=setInterval(()=>{
        if(this.inputDeadline!==undefined && Date.now()>=this.inputDeadline)this.stop('venció la habilitación del mando');
        if(this.checkPending())return;
        if(!this.checkStatusAge())return;
        if(this.held)this.send();
      },100);
    };
    socket.onmessage=e=>{
      if(this.socket!==socket)return;
      try {
        const d=JSON.parse(e.data);
        if(d?.type==='status'){
          if(!this.validStatus(d)){this.disconnect('estado inválido');this.state.set('Respuesta inválida');return;}
          const now = Date.now();
          const gapMs = now - this.lastStatus;
          const previous = this.telemetry();
          if (!previous || gapMs > STATUS_STOP_TIMEOUT_MS ||
              previous.active !== d.active || previous.tuningReady !== d.tuningReady ||
              previous.leftPresent !== d.leftPresent || previous.rightPresent !== d.rightPresent ||
              ((this.held || d.active || now < this.captureUntil) && now - this.lastSample >= 500)) {
            const {active, left, right, leftPresent, rightPresent, tuningReady, uptimeMs, controller, encoders} = d;
            this.record('telemetría', {gapMs, active, left, right, leftPresent, rightPresent, tuningReady, uptimeMs, controller, encoders, lastUiSeq:this.seq ? (this.seq-1)>>>0 : null});
            this.lastSample = now;
          }
          this.telemetry.set(d);this.lastStatus=Date.now();
          this.hasStatus=d.tuningVersion===2 && d.tuningReady===true;
          if(!this.hasStatus)this.stop('controladores no disponibles');
          this.state.set(this.hasStatus?'Conectado':d.tuningVersion===2?'Esperando Minis compatibles':'Actualizá la ESP8266');
        }
        if(d?.type==='error'){
          this.record('error del rover', {reason:d.reason});
          if(d.reason==='tuningUnavailable'){
            this.hasStatus=false;
            this.stop('controladores no disponibles');
            this.state.set('Esperando Minis compatibles');
            return;
          }
          this.disconnect();
          this.state.set(d.reason==='busy'?'Otro controlador está activo':'Comando rechazado');
        }
      }catch {this.disconnect('mensaje ilegible');this.state.set('Respuesta inválida');}
    };
    socket.onerror=()=>{if(this.socket===socket){this.disconnect('error de transporte WebSocket');this.state.set('Error de conexión');}};
    socket.onclose=e=>{
      if(this.socket!==socket)return;
      this.record('cierre WebSocket', {code:e?.code, reason:e?.reason, clean:e?.wasClean});
      this.disconnect('cierre remoto o de red');
      this.state.set(`Conexión cerrada (${e?.code ?? 'sin código'})`);
    };
  }
  responseExponent=1;
  shape(value:number){const v=Math.max(-1,Math.min(1,value));return Math.sign(v)*Math.pow(Math.abs(v),this.responseExponent);}
  setMotorTuning(referencePwm:number,rampStep:number) {
    this.stop('cambio de ajuste');
    if(this.motorTuning.referencePwm===referencePwm && this.motorTuning.rampStep===rampStep)return;
    this.motorTuning={referencePwm,rampStep};
    this.send();
  }
  setCommand(linear:number,angular:number,power:number) {
    if(![linear,angular,power].every(Number.isFinite))return;
    this.command={linear,angular,power:Math.round(Math.max(20,Math.min(255,power)))};
    if(this.held)this.send();
  }
  isHolding() { return this.held; }
  hold(inputLeaseMs?:number) {
    if(this.socket?.readyState!==WebSocket.OPEN || !this.hasStatus)return;
    if(!this.checkStatusAge())return;
    const wasHeld=this.held;
    this.inputDeadline=inputLeaseMs===undefined?undefined:Date.now()+inputLeaseMs;
    this.held=true;
    if(!wasHeld){
      this.send();
      this.record('mando habilitado', {...this.command, ...this.motorTuning});
    }
  }
  stop(reason = 'mando liberado') {
    const wasHeld=this.held;
    this.inputDeadline=undefined;
    this.held=false;
    // pointerup, lostpointercapture and blur can report the same release.
    if(wasHeld){
      this.captureUntil = Date.now() + 5000;
      const seq = this.send();
      this.record('parada solicitada', {reason, seq:seq ?? null});
    }
  }
  disconnect(reason = 'desconexión local') {
    const details = this.socket ? {reason, held:this.held, statusAgeMs:this.telemetry() ? Date.now()-this.lastStatus : null} : null;
    this.stop(reason);if(this.timer)clearInterval(this.timer);this.timer=undefined;
    const socket=this.socket;this.socket=undefined;socket?.close();
    this.connectionOpen.set(false);
    this.hasStatus=false;this.telemetry.set(null);this.state.set('Desconectado');
    this.lastSent.set(null);
    if(details)this.record('desconexión', details);
  }
  private checkStatusAge(): boolean {
    const age = Date.now() - this.lastStatus;
    if (age > STATUS_DISCONNECT_TIMEOUT_MS) {
      this.disconnect('3 s sin telemetría');
      this.state.set('Sin respuesta');
      return false;
    }
    if (age > STATUS_STOP_TIMEOUT_MS) {
      this.hasStatus = false;
      if(this.state()!=='Esperando telemetría')this.record('telemetría interrumpida', {ageMs:age});
      this.stop('600 ms sin telemetría');
      this.state.set('Esperando telemetría');
      return false;
    }
    return true;
  }
  private validStatus(d:unknown):d is RoverStatus {
    if(!d || typeof d!=='object')return false;
    const s=d as RoverStatus;
    return s.type==='status' && typeof s.active==='boolean' &&
      typeof s.leftPresent==='boolean' && typeof s.rightPresent==='boolean' &&
      Number.isInteger(s.left) && Math.abs(s.left)<=255 &&
      Number.isInteger(s.right) && Math.abs(s.right)<=255 &&
      (s.referencePwm===undefined || (Number.isInteger(s.referencePwm) && s.referencePwm>=0 && s.referencePwm<=255)) &&
      (s.rampStep===undefined || (Number.isInteger(s.rampStep) && s.rampStep>=1 && s.rampStep<=50)) &&
      (s.encoders===undefined || (!!s.encoders && this.validEncoders(s.encoders.left) && this.validEncoders(s.encoders.right)));
  }
  private validEncoders(s:EncoderSide):boolean {
    if(!s || typeof s.valid!=='boolean')return false;
    if(!s.valid)return true;
    return Number.isInteger(s.m1Ticks) && Number.isInteger(s.m2Ticks) &&
      typeof s.ageMs==='number' && Number.isFinite(s.ageMs) && s.ageMs>=0 && s.ageMs<600 &&
      [s.m1Pps,s.m2Pps].every(value=>value===null || Number.isFinite(value));
  }
  private send() {
    const socket=this.socket;if(socket?.readyState!==WebSocket.OPEN)return;
    if(this.checkPending())return;
    // Brief buffering is normal. Skip motion updates until it drains,
    // but allow one STOP behind the outstanding command when released.
    if(socket.bufferedAmount>0 && this.held)return;
    if(socket.bufferedAmount===0)this.pendingSince=Date.now();
    const c=this.held?this.command:{...this.command,linear:0,angular:0};
    const packet:DriveCommand={type:'drive',linear:this.shape(c.linear),angular:this.shape(c.angular),
      power:c.power,...this.motorTuning,seq:this.seq++>>>0};
    socket.send(JSON.stringify(packet));
    this.lastSent.set(packet);
    return packet.seq;
  }
  private checkPending():boolean {
    const socket=this.socket;
    if(!socket || socket.bufferedAmount===0)return false;
    if(socket.bufferedAmount<=4096 && Date.now()-this.pendingSince<200)return false;
    this.record('envío trabado', {bufferedBytes:socket.bufferedAmount, ageMs:Date.now()-this.pendingSince, held:this.held});
    this.held=false;this.disconnect('envío trabado');
    this.state.set('Envío trabado: conexión cerrada');return true;
  }
}
