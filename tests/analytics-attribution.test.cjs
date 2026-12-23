// Run: node --test tests/analytics-attribution.test.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const pages = ["index.html","app.html","connect.html","events.html","beliefs.html","meet-rich-and-kim.html","give.html","privacy-policy.html"];

function simulate(page,{referrer='',search='',consent='yes',hash='',hostname='risecity.now',pathname='/'+page}={}){
  const html=readFileSync(join(__dirname,'..',page),'utf8');
  const code=html.match(/<!-- RISE_ANALYTICS_BEGIN -->\s*<script>([\s\S]*?)<\/script>\s*<!-- RISE_ANALYTICS_END -->/)[1];
  const window={}, scripts=[], handlers={}, prefHandlers={};
  let value=consent;
  const prefs={
    querySelector(selector){
      return {addEventListener(name,fn){prefHandlers[selector]=fn;}};
    }
  };
  const document={
    referrer, readyState:'complete', cookie:'',
    getElementById(){return page==='privacy-policy.html'?prefs:null;},
    addEventListener(name,fn){handlers[name]=fn;},
    createElement(){return {};},
    head:{appendChild(node){scripts.push(node);}}
  };
  class Element{constructor(event){this.event=event;}closest(){return this;}getAttribute(){return this.event;}}
  vm.runInNewContext(code,{window,document,location:{hostname,origin:'https://'+hostname,pathname,search,hash},URL,URLSearchParams,Element,
    localStorage:{getItem(){return value;},setItem(key,v){value=v;}}});
  const entries=()=>Array.from(window.dataLayer||[],args=>Array.from(args));
  const acquisition=()=>entries().find(x=>x[0]==='set'&&x[1]?.campaign_source)?.[1];
  return {entries,acquisition,scripts,window,click:(event)=>handlers.click?.({target:new Element(event)}),prefHandlers};
}
function pair(state){const value=state.acquisition();return value?[value.campaign_source,value.campaign_medium]:undefined;}

for(const page of pages){
  test(page+' preserves consent and a single sanitized pageview',()=>{
    const disabled=simulate(page,{referrer:'https://www.google.com/search?q=private-marker',consent:null});
    assert.equal(disabled.scripts.length,0);
    assert.equal(disabled.entries().length,0);
    const enabled=simulate(page,{referrer:'https://www.google.com/search?q=private-marker',search:'?secret=private-marker',hash:'#private-marker'});
    assert.equal(enabled.scripts.length,1);
    assert.deepEqual(pair(enabled),['google','organic']);
    const calls=enabled.entries();
    const view=calls.filter(x=>x[0]==='event'&&x[1]==='page_view');
    assert.equal(view.length,1);
    assert.equal(view[0][2].page_referrer,'');
    assert.equal(view[0][2].page_location,'https://risecity.now/'+page);
    const config=calls.find(x=>x[0]==='config')[2];
    assert.equal(config.ignore_referrer,true);
    assert.equal(config.send_page_view,false);
    assert.equal(config.allow_google_signals,false);
    assert.equal(config.allow_ad_personalization_signals,false);
    assert.equal(JSON.stringify(calls).includes('private-marker'),false);
  });
}
test('common public referrers are classified without their URLs',()=>{
  for(const [url,source,medium] of [
    ['https://www.google.co.uk/search?q=private-marker','google','organic'],
    ['https://www.google.com.co/','google','organic'],
    ['https://www.bing.com/search?q=private-marker','bing','organic'],
    ['https://l.facebook.com/l.php?u=private-marker','facebook','social'],
    ['https://l.instagram.com/?u=private-marker','instagram','social'],
    ['https://www.youtube.com/watch?v=private-marker','youtube','social'],
    ['https://www.tiktok.com/@private-marker','tiktok','social'],
    ['https://private-service.example/u/private-marker','other','referral'],
    ['https://www.google.com.evil.example/private-marker','other','referral'],
    ['https://mail.google.com/mail/u/private-marker','other','referral']
  ]){
    const state=simulate('index.html',{referrer:url});
    assert.deepEqual(pair(state),[source,medium]);
    assert.equal(JSON.stringify(state.entries()).includes('private-marker'),false);
    if(source==='other')assert.equal(JSON.stringify(state.entries()).includes(new URL(url).hostname),false);
  }
});
test('direct, internal, malformed and tagged arrivals are not overwritten',()=>{
  for(const referrer of ['','https://risecity.now/app.html','https://app.risecity.now/read/#private-marker','not a url','file:///private-marker']){
    assert.equal(pair(simulate('index.html',{referrer})),undefined);
  }
  for(const search of ['?gclid=private-marker','?utm_medium=cpc','?utm_source=private-marker']){
    const state=simulate('index.html',{referrer:'https://www.google.com',search});
    assert.equal(pair(state),undefined);
    assert.equal(JSON.stringify(state.entries()).includes('private-marker'),false);
  }
});
test('existing opt-in / opt-out, CTA allowlist and app protections are unchanged',()=>{
  const pref=simulate('privacy-policy.html',{consent:'no',referrer:'https://www.google.com/'});
  assert.equal(pref.scripts.length,0);
  pref.prefHandlers['[data-analytics-allow]']();
  assert.deepEqual(pair(pref),['google','organic']);
  assert.equal(pref.scripts.length,1);
  pref.click('coffee_booking_click');
  pref.click('private-marker');
  assert.equal(pref.entries().filter(x=>x[0]==='event'&&x[1]==='coffee_booking_click').length,1);
  assert.equal(JSON.stringify(pref.entries()).includes('private-marker'),false);
  pref.prefHandlers['[data-analytics-decline]']();
  assert.equal(pref.window['ga-disable-G-ZJKFWPZF3H'],true);
  pref.click('coffee_booking_click');
  assert.equal(pref.entries().filter(x=>x[0]==='event'&&x[1]==='coffee_booking_click').length,1);
  for(const extra of [{pathname:'/read/'},{pathname:'/',hash:'#private'},{pathname:'/',search:'?private=1'}]){
    assert.equal(simulate('index.html',{hostname:'app.risecity.now',...extra}).scripts.length,0);
  }
});
