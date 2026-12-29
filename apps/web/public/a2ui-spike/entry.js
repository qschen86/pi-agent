// Experiment only: never sends actions or imports runtime/session data.
const start=performance.now();
const report=document.getElementById('metrics'), target=document.getElementById('surface');
const metrics={mode:new URLSearchParams(location.search).get('mode')||'official',csp:[],interactionMs:[]};
const show=()=>{report.textContent=JSON.stringify(metrics,null,2);};
addEventListener('securitypolicyviolation',e=>{metrics.csp.push({directive:e.effectiveDirective,blocked:e.blockedURI});show();});
if(typeof PerformanceObserver!=='undefined') {
 for(const type of ['paint','largest-contentful-paint','event']) if(PerformanceObserver.supportedEntryTypes.includes(type)) {
  new PerformanceObserver(list=>{for(const e of list.getEntries()){if(type==='paint')metrics[e.name]=e.startTime;else if(type==='largest-contentful-paint')metrics.lcpMs=e.startTime;else if(e.interactionId)metrics.lastInteractionDurationMs=e.duration;}show();}).observe({type,buffered:true});
 }
}
const values={principal:2000,rate:5,years:10};
const labels={principal:'Principal',rate:'Annual return (%)',years:'Years'};
try {
 if(metrics.mode==='iframe') {
   const frame=document.createElement('iframe'); frame.title='Official renderer comparison';frame.src='./index.html?mode=official';target.append(frame);
   frame.addEventListener('load',()=>{metrics.frameLoadMs=performance.now()-start;metrics.note='Load event alone does not establish successful iframe rendering; inspect the frame and CSP.';show();});
 } else if(metrics.mode==='native') {
   const output=document.createElement('output');
   const recalc=()=>{output.textContent=(values.principal*Math.pow(1+values.rate/100,values.years)).toFixed(2);};
   for(const name of Object.keys(values)) {
     const label=document.createElement('label');label.className='field';label.textContent=labels[name];
     const input=document.createElement('input');input.type='number';input.value=values[name];input.min='0';input.max=name==='principal'?'1000000000000':'100';input.step=name==='years'?'1':'any';
     input.addEventListener('input',()=>{const t=performance.now();if(input.checkValidity())values[name]=Number(input.value);recalc();requestAnimationFrame(()=>{metrics.interactionMs.push(performance.now()-t);show();});});
     label.append(input);target.append(label);
   }
   target.append(output);recalc();
 } else {
   const {mount}=await import('./official.generated.js');await mount(target,values,metrics,show);
 }
 requestAnimationFrame(()=>requestAnimationFrame(()=>{metrics.readyMs=performance.now()-start;metrics.note=metrics.note||'Ready time is an instrumented frame estimate, not real-device INP or FCP.';show();}));
} catch(e) {metrics.error=String(e);show();}
