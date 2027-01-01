import { Chess, validateFen } from 'chess.js';
import './style.css';

const app = document.querySelector('#app');
const glyph = {wk:'♔',wq:'♕',wr:'♖',wb:'♗',wn:'♘',wp:'♙',bk:'♚',bq:'♛',br:'♜',bb:'♝',bn:'♞',bp:'♟'};
const names = {k:'король',q:'ферзь',r:'ладья',b:'слон',n:'конь',p:'пешка'};
let chess = new Chess(), flipped = false, selected = null, legal = [], editing = false, palette = null, editBoard = {}, editTurn = 'w', editCastling = '-', history = [], cursor = 0, analysis = null, variations = [], worker = null, engineReady = false, engineTimer, engineGeneration = 0, searchActive = false, pendingFen = null, searchLines = {}, showHint = true, statusMessage = '', statusError = false, reviewWorker = null, reviewing = null;
const files = 'abcdefgh';
const hintColors=['#c9ef7d','#f3c76e','#ed9678','#8ccfff','#c8afff','#78e0d1']
let hintCount=3
function esc(s){return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function resetHistory(){
 reviewWorker?.terminate()
 reviewWorker=reviewing=null
 history=[{fen:chess.fen()}]
 cursor=0
}
resetHistory()
function save(move){
 history.length=cursor+1
 history.push({move,fen:chess.fen()})
 cursor++
 selected=null
 legal=[]
 statusMessage=''
 analyse()
 startReview()
 render()
}
function switchTurn(){
 if(chess.isCheck())return
 if(history[cursor].move?.san==='--'){restore(cursor-1);return}
 save(chess.move('--'))
}
function classify(move,before,after){
 const value=s=>s.cp??Math.sign(s.mate)*10000
 const loss=Math.max(0,(value(before)-value(after))*(move.color==='w'?1:-1))
 const label=loss>=300?'Зевок':loss>=150?'Ошибка':loss>=70?'Неточность':'Хороший ход'
 return {loss,label}
}
function scoreLabel(score){if(score.mate!==undefined)return `мат ${score.mate>0?'+':''}${score.mate}`;return `${score.cp>=0?'+':''}${(score.cp/100).toFixed(2)}`}
// Process moves sequentially so a quick reply doesn't cancel the previous evaluation.
function startReview(){
 if(reviewing)return
 const needsReview=entry=>entry.move && entry.move.san!=='--' && !entry.review
 const entry=needsReview(history[cursor])?history[cursor]:history.find(needsReview)
 if(!entry)return
 reviewing=entry
 const {move}=entry
 let last=null,before=null
 const initialized=!!reviewWorker
 const w=reviewWorker??=new Worker('/stockfish/stockfish.js')
 function run(fen){
   last=null
   const c=new Chess(fen)
   if(c.isGameOver()){
     last=c.isCheckmate()?{mate:c.turn()==='w'?-1:1,pv:[]}:{cp:0,pv:[]}
     finish()
     return
   }
   w.postMessage('position fen '+fen)
   w.postMessage('go depth 12')
 }
 function finish(){
   if(last&&!before){before=last;run(move.after);return}
   entry.review=last?{before,after:last,...classify(move,before,last)}:{error:true}
   reviewing=null
   if(!editing&&history.includes(entry))render()
   startReview()
 }
 w.onmessage=e=>{
   if(reviewWorker!==w||reviewing!==entry)return
   const line=String(e.data)
   if(line==='uciok')w.postMessage('isready')
   else if(line==='readyok')run(move.before)
   else if(line.startsWith('bestmove'))finish()
   else if(line.startsWith('info depth ')&&line.includes(' pv ')){
     const match=line.match(/\bscore (cp|mate) (-?\d+)/)
     if(match){
       const sign=(before?move.after:move.before).split(' ')[1]==='w'?1:-1
       last={[match[1]]:Number(match[2])*sign,pv:line.split(' pv ')[1].trim().split(' ')}
     }
   }
 }
 w.onerror=()=>{
   if(reviewWorker!==w)return
   w.terminate()
   reviewWorker=null
   last=null
   finish()
 }
 if(initialized)run(move.before)
 else w.postMessage('uci')
}
function reviewLine(fen,pv){const c=new Chess(fen),out=[];for(const u of (pv||[]).slice(0,4)){try{const m=c.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'});out.push((m.color==='w'?m.before.split(' ')[5]+'.':out.length===0?m.before.split(' ')[5]+'...':'')+m.san)}catch{break}}return out.join(' ')}
function reviewHTML(){
 const {move,review}=history[cursor]
 if(editing||!move||move.san==='--')return ''
 if(!review)return `<div class="move-review"><strong>Разбираем ${esc(move.san)}…</strong><p>Движок сравнивает позицию до и после хода.</p></div>`
 if(review.error)return '<div class="move-review"><strong>Не удалось оценить ход</strong><p>Попробуйте нажать на него ещё раз.</p></div>'
 const {before,after,loss,label}=review
 let detail=loss>=70?`Оценка ухудшилась примерно на ${(loss/100).toFixed(1)} пешки для стороны, сделавшей ход.`:'По расчёту движка ход не привёл к заметному ухудшению позиции.';if(before.mate!==undefined||after.mate!==undefined)detail='Один из вариантов содержит форсированный мат. Сравните оценки и продолжение движка.';
 let alternative='';if(before.pv?.length){try{const c=new Chess(move.before),u=before.pv[0],m=c.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'});alternative=`Лучшее продолжение до хода: ${m.san}.`}catch{}}
 return `<div class="move-review"><div class="review-title"><span>РАЗБОР ХОДА ${esc(move.san)}</span><strong class="${loss>=150?'review-bad':''}">${label}</strong></div><p>${detail}</p><p>Оценка белых: ${scoreLabel(before)} → ${scoreLabel(after)}. ${esc(alternative)}</p>${after.pv?.length?`<p>Возможное продолжение после хода: ${esc(reviewLine(move.after,after.pv))}.</p>`:''}<small>Приблизительная оценка Stockfish на глубине 12. Расчёт не объясняет конкретный тактический мотив.</small></div>`}
function restore(i){
 if(i<0||i>=history.length||editing)return
 cursor=i
 chess=new Chess(history[0].fen)
 for(const entry of history.slice(1,i+1))chess.move(entry.move.san)
 selected=null
 legal=[]
 if(history[i].review?.error)delete history[i].review
 startReview()
 analyse()
 render()
}
function castleTarget(m,sq){
 return (m.flags.includes('k')&&sq==='h'+m.from[1])||
        (m.flags.includes('q')&&sq==='a'+m.from[1])
}
function getPieces(){if(editing)return editBoard; const out={}; chess.board().flat().filter(Boolean).forEach(p=>out[p.square]=p.color+p.type);return out;}
function boardHTML(){
 const {move:last,review}=editing?{}:history[cursor]
 const mark=review?.loss>=300?'??':review?.loss>=150?'?':''
 const pieces=getPieces(), ranks=flipped?[1,2,3,4,5,6,7,8]:[8,7,6,5,4,3,2,1], fs=flipped?[...files].reverse():[...files];return ranks.flatMap((rank,ri)=>fs.map((file,fi)=>{const sq=file+rank, piece=pieces[sq], light=(files.indexOf(file)+rank)%2===0, marked=mark&&last?.to===sq, target=legal.find(m=>m.to===sq), hint=showHint&&!editing&&analysis?.best?.slice(0,2)===sq;return `<button class="square ${light?'light':'dark'} ${selected===sq?'selected':''} ${last&&last.san!=='--'&&(last.from===sq||last.to===sq)?'last':''} ${hint?'hint-source':''}" data-square="${sq}" ${editing&&piece?'draggable="true"':''} aria-label="${sq}${piece?' '+(piece[0]==='w'?'белые ':'чёрные ')+names[piece[1]]:''}${marked?', '+review.label:''}" ${marked?`title="${review.label}"`:''}>
${marked?`<span aria-hidden="true" class="move-mark ${mark==='??'?'blunder':''}">${mark}</span>`:''}${fi===0?`<span class="rank">${rank}</span>`:''}${ri===7?`<span class="file">${file}</span>`:''}${target?`<span class="legal ${piece?'capture':''}"></span>`:''}${piece?`<span class="piece ${piece[0]==='w'?'white':'black'}">${glyph[piece]}</span>`:''}</button>`})).join('');}
function arrowsHTML(){
 if(!showHint||editing||!variations.length)return '';
 const colors=hintColors;
 const point=sq=>{const file=files.indexOf(sq[0]),rank=Number(sq[1]);return {x:((flipped?7-file:file)+.5)*12.5,y:((flipped?rank-1:8-rank)+.5)*12.5}};
 const arrows=variations.map((v,i)=>{const a=point(v.best.slice(0,2)),b=point(v.best.slice(2,4)),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),ux=dx/len,uy=dy/len,ex=b.x-ux*3,ey=b.y-uy*3,shared=variations.filter(x=>x.best.slice(2,4)===v.best.slice(2,4))
 const index=shared.indexOf(v), columns=Math.min(2,shared.length)
 const badgeX=b.x+(index%columns-(columns-1)/2)*5
 const badgeY=Math.max(7.7,Math.min(92.3,b.y))+(Math.floor(index/2)-(Math.ceil(shared.length/2)-1)/2)*5
 return `<g class="hint-arrow"><line x1="${a.x}" y1="${a.y}" x2="${ex}" y2="${ey}" stroke="${colors[i]}" marker-end="url(#arrow-${i})"/><circle cx="${badgeX}" cy="${badgeY}" r="2.4" fill="${colors[i]}"/><text x="${badgeX}" y="${badgeY}" dy=".35em">${i+1}</text></g>`}).reverse().join('');
 return `<svg class="arrows" viewBox="0 0 100 100" aria-hidden="true"><defs>${colors.map((c,i)=>`<marker id="arrow-${i}" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L5,2.5 L0,5 Z" fill="${c}"/></marker>`).join('')}</defs>${arrows}</svg>`;
}
function evaluation(){if(!analysis)return '—'; if(analysis.mate!==undefined)return `#${analysis.mate}`; return `${analysis.cp>=0?'+':''}${(analysis.cp/100).toFixed(1)}`;}
function lineText(){if(!analysis?.pv?.length)return 'Вариант появится после расчёта';const c=new Chess(chess.fen());let out=[];for(const u of analysis.pv.slice(0,8)){try{const m=c.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'});out.push((m.color==='w'?`${m.before.split(' ')[5]}. `:out.length===0?`${m.before.split(' ')[5]}... `:'')+m.san)}catch{break}}return out.join(' ');}
function moveText(u){try{const c=new Chess(chess.fen());return c.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'}).san}catch{return u}}
function bestText(){if(!analysis?.best)return 'Ожидание расчёта';try{const c=new Chess(chess.fen()), u=analysis.best, m=c.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'});return `${m.san} · ${u.slice(0,2)} → ${u.slice(2,4)}`}catch{return 'Нет доступных ходов'}}
function gameStatus(){if(editing)return 'Режим расстановки'; if(chess.isCheckmate())return 'Мат';if(chess.isDraw())return 'Ничья';return chess.turn()==='w'?'Ход белых':'Ход чёрных';}
function moveButton(index){
 const {move,review}=history[index]
 const badge=review?.loss>=70?`<small class="grade ${review.loss>=300?'blunder':''}">${review.label}</small>`:''
 return `<button data-history="${index}" class="${cursor===index?'active':''}">${move.san==='--'?'Пропуск':esc(move.san)}${badge}</button>`
}
function render(){
 const rows=[]
 for(let i=1;i<history.length;i++){
   const move=history[i].move
   const white=move.color==='w'?moveButton(i):'<span>…</span>'
   if(move.color==='w')i++
   const black=i<history.length?moveButton(i):'<span></span>'
   rows.push(`<div class="move-row"><span>${move.before.split(' ')[5]}.</span>${white}${black}</div>`)
 }
 const grade=history[cursor].review
 const moves=history.filter(entry=>entry.move&&entry.move.san!=='--')
 const scroll=app.querySelector('.moves-list')?.scrollTop||0
app.innerHTML=`<header class="topbar"><div class="brand"><div class="brand-mark">♞</div><div>ХОД <span>МЫСЛИ</span><small>ШАХМАТНАЯ МАСТЕРСКАЯ</small></div></div><div class="top-center"><span class="live-dot"></span> ВАШЕ ПРОСТРАНСТВО ДЛЯ АНАЛИЗА</div><div class="top-right">ДУМАЙТЕ НА ХОД ВПЕРЁД <span>✳</span></div></header>
<main><div class="page-heading"><div><div class="eyebrow"><span>МАСТЕРСКАЯ</span><b>/</b> АНАЛИЗ ПОЗИЦИИ</div><h1>Каждый ход <em>имеет значение.</em></h1><p>Исследуйте позицию, находите сильнейшие продолжения и играйте увереннее.</p></div><div class="heading-index"><span>ВАША ДОСКА</span><strong>01 <i>/ 01</i></strong></div></div>
<div class="workspace"><section class="board-column"><div class="board-top"><div><span class="section-label">ПОЗИЦИЯ НА ДОСКЕ</span><span class="board-status"><i></i>${gameStatus()}</span></div><div class="turn-actions">${editing?'':`<button id="switchTurn" ${chess.isCheck()?'disabled title="Нельзя пропустить ход под шахом"':''}>${chess.isCheck()?'Шах':'Сменить ход'}</button>`}<button class="icon-btn" id="flip" title="Перевернуть доску" aria-label="Перевернуть доску">⇅</button></div></div><div class="board-shell"><div class="board">${boardHTML()}${arrowsHTML()}</div></div><div class="board-bottom"><div class="player"><span class="player-avatar">♟</span><div><strong>${editing?'Редактор позиции':gameStatus()}</strong><small>${editing?'Выберите фигуру и нажмите на клетку':grade?.loss>=70?esc(history[cursor].move.san)+' · '+grade.label:'Нажмите на фигуру, затем на клетку'}</small></div></div><div class="board-actions"><button class="icon-btn" id="back" title="Назад">←</button><button class="icon-btn" id="forward" title="Вперёд">→</button><button class="icon-btn" id="reset" title="Начальная позиция">↺</button></div></div></section>
<aside class="side-column"><div class="panel analysis-panel"><div class="panel-heading"><div><span class="overline">ВАШ ПОМОЩНИК</span><h2>Анализ позиции <span>✳</span></h2></div><span class="engine-tag"><i></i>${engineReady?'ДВИЖОК АКТИВЕН':'ЗАГРУЗКА'}</span></div><div class="eval-card"><div><span class="overline">ОЦЕНКА ПОЗИЦИИ</span><div class="eval-number">${evaluation()} <small>${analysis?.mate!==undefined?'мат':' '}</small></div></div><div class="eval-explain">${editing?'Завершите расстановку для анализа':analysis?'Оценка с точки зрения белых':'Движок изучает позицию'}<br><span>${analysis?.depth?'Глубина '+analysis.depth:'Stockfish'}</span></div></div><div class="best-label"><span>ЛУЧШЕЕ ПРОДОЛЖЕНИЕ</span><span>↗</span></div><div class="best-move"><div class="best-icon">✦</div><div><small>РЕКОМЕНДАЦИЯ ДВИЖКА</small><strong>${editing?'Расставьте фигуры':bestText()}</strong></div><button id="hint" class="hint-toggle ${showHint?'on':''}" aria-pressed="${showHint}" title="Показать или скрыть стрелки на доске">◉</button></div><div class="hint-count" role="group" aria-label="Количество лучших ходов">
<span>Подсказки</span>
${hintColors.map((_,i)=>`<button data-count="${i+1}" aria-pressed="${hintCount===i+1}">${i+1}</button>`).join('')}
</div><div class="suggestions">${variations.map((v,i)=>`<div><span class="suggestion-number" style="background:${hintColors[i]}">${i+1}</span><strong>${esc(moveText(v.best))}</strong><small>${v.mate!==undefined?'мат '+v.mate:(v.cp>=0?'+':'')+(v.cp/100).toFixed(1)}</small></div>`).join('')}</div><div class="variation"><span>ВАРИАНТ</span><p>${editing?'Анализ начнётся после применения позиции.':lineText()}</p></div></div>
<div class="panel moves-panel"><div class="panel-heading compact"><div><span class="overline">ХРОНИКА ПАРТИИ</span><h2>История ходов</h2></div><span class="count">${moves.length} ХОДОВ</span></div><div class="moves-list">${rows.length?rows.join(''):'<div class="empty-moves"><span>♧</span><p>Партия только начинается.<br>Сделайте первый ход на доске.</p></div>'}</div><div class="history-nav"><button id="first">|←</button><button id="prev">←</button><button id="next">→</button><button id="end">→|</button></div>${reviewHTML()}</div></aside></div>
<section class="tools"><div class="tools-head"><div><span class="overline">БОЛЬШЕ ВОЗМОЖНОСТЕЙ</span><h2>Ваша доска. <em>Ваши правила.</em></h2></div><p>Настройте позицию для разбора любой идеи.</p></div><div class="tool-buttons"><button id="edit" class="tool-card"><span class="tool-icon">♙</span><span><strong>${editing?'Завершить расстановку':'Расставить фигуры'}</strong><small>${editing?'Применить позицию':'Создайте свою позицию на доске'}</small></span><b>↗</b></button><button id="flip2" class="tool-card"><span class="tool-icon">⇅</span><span><strong>Перевернуть доску</strong><small>Взгляните с другой стороны</small></span><b>↗</b></button><button id="fenToggle" class="tool-card"><span class="tool-icon">⌘</span><span><strong>Импорт / экспорт FEN</strong><small>Поделитесь позицией</small></span><b>↗</b></button></div><div id="editor" class="editor ${editing?'':'hidden'}"><div class="editor-title"><div><span class="overline">РЕДАКТОР</span><h3>Расстановка фигур</h3></div><button id="clear" class="text-button">Очистить доску</button></div><p>Перетащите фигуру на доске или выберите её и нажмите нужную клетку. Чтобы удалить фигуру, вынесите её за пределы доски или воспользуйтесь крестиком. Чтобы добавить фигуру, выберите её ниже.</p><div class="palette">${['wk','wq','wr','wb','wn','wp','bk','bq','br','bb','bn','bp','erase'].map(p=>`<button data-palette="${p}" ${p!=='erase'?'draggable="true"':''} class="${palette===p?'chosen':''}" title="${p==='erase'?'Удалить фигуру':names[p[1]]}">${p==='erase'?'×':glyph[p]}</button>`).join('')}</div><div class="castling">Рокировка ${rights.map(r=>`<label><input type="checkbox" data-right="${r[0]}" ${available(r)?'':'disabled'} ${editCastling.includes(r[0])?'checked':''}> ${r[4]}</label>`).join('')}</div><div class="editor-footer"><label>Сейчас ходят <select id="turn"><option value="w" ${editTurn==='w'?'selected':''}>Белые</option><option value="b" ${editTurn==='b'?'selected':''}>Чёрные</option></select></label><div><button id="cancelEdit" class="secondary">Отмена</button><button id="applyEdit" class="primary">Применить позицию →</button></div></div></div><div id="fenPanel" class="fen-panel hidden"><label for="fen">FEN ПОЗИЦИИ</label><div><input id="fen" value="${esc(chess.fen())}"><button id="loadFen" class="primary">Загрузить</button><button id="copyFen" class="secondary">Копировать</button></div></div><div class="message ${statusError?'error':''}">${esc(statusMessage)}</div></section><footer><div class="brand footer-brand"><div class="brand-mark">♞</div><div>ХОД <span>МЫСЛИ</span></div></div><span>НЕ СПЕШИТЕ. ЛУЧШИЙ ХОД УЖЕ ГДЕ-ТО ЗДЕСЬ.</span><span>СДЕЛАНО ДЛЯ ТЕХ, КТО ДУМАЕТ ♟</span></footer></main>`;
bind()
 const list=app.querySelector('.moves-list')
 list.scrollTop=scroll
 const active=list.querySelector('.active')
 if(active){
   const offset=active.getBoundingClientRect().top-list.getBoundingClientRect().top
   if(offset<0)list.scrollTop+=offset
   else if(offset+active.offsetHeight>list.clientHeight)list.scrollTop+=offset+active.offsetHeight-list.clientHeight
 }
}
const rights=[
 ['K','w','1','h','Белые O-O'],['Q','w','1','a','Белые O-O-O'],
 ['k','b','8','h','Чёрные O-O'],['q','b','8','a','Чёрные O-O-O']
]
function available([,color,rank,file]){
 return editBoard['e'+rank]===color+'k'&&editBoard[file+rank]===color+'r'
}
let eligibleRights=''
function eligibleCastling(){
 return rights.filter(available).map(r=>r[0]).join('')
}
function syncCastling(){
 const current=eligibleCastling()
 // Keep explicit exclusions until the king or rook is placed anew.
 editCastling=[...current].filter(key=>editCastling.includes(key)||!eligibleRights.includes(key)).join('')||'-'
 eligibleRights=current
}
function boardFen(){let rows=[];for(let r=8;r>=1;r--){let row='',empty=0;for(const f of files){let p=editBoard[f+r];if(!p){empty++;continue}if(empty){row+=empty;empty=0}row+=p[0]==='w'?p[1].toUpperCase():p[1]}if(empty)row+=empty;rows.push(row)}return `${rows.join('/')} ${editTurn} ${editCastling} - 0 1`;}
function doApply(){const fen=boardFen(), valid=validateFen(fen);if(!valid.ok){statusMessage='Не удалось применить позицию: '+valid.error;statusError=true;render();return}try{chess=new Chess(fen);editing=false;selected=null;legal=[];statusMessage='Позиция применена.';statusError=false;resetHistory();analyse();render()}catch(e){statusMessage='Ошибка позиции: '+e.message;statusError=true;render()}}
function bind(){
 document.querySelectorAll('[data-count]').forEach(button=>button.onclick=()=>{
   const count=Number(button.dataset.count)
   showHint=true
   if(count!==hintCount){
     hintCount=count
     if(!editing)analyse()
   }
   render()
 })
 document.querySelectorAll('[data-right]').forEach(box=>box.onchange=()=>{
   editCastling=Array.from(document.querySelectorAll('[data-right]:checked'),el=>el.dataset.right).join('')||'-'
 })
 document.querySelectorAll('[data-square]').forEach(el=>el.onclick=()=>{const sq=el.dataset.square;if(editing){if(palette==='erase'){if(editBoard[sq]){delete editBoard[sq];syncCastling()}selected=null}else if(palette){editBoard[sq]=palette;syncCastling();palette=null;selected=null}else if(selected){if(selected===sq)selected=null;else{editBoard[sq]=editBoard[selected];delete editBoard[selected];syncCastling();selected=null}}else if(editBoard[sq])selected=sq;statusMessage='';render();return}const move=legal.find(m=>m.to===sq||castleTarget(m,sq));if(move){let promotion='q';if(move.flags.includes('p')){const choice=prompt('Превратить пешку в фигуру: q — ферзь, r — ладья, b — слон, n — конь','q');if(choice===null)return;promotion=['q','r','b','n'].includes(choice.toLowerCase())?choice.toLowerCase():'q'}save(chess.move({from:selected,to:move.to,promotion}));return}const p=chess.get(sq);selected=p&&p.color===chess.turn()?sq:null;legal=selected?chess.moves({square:selected,verbose:true}):[];render()});
const on=(id,fn)=>document.getElementById(id).onclick=fn;if(!editing)on('switchTurn',switchTurn);on('flip',()=>{flipped=!flipped;render()});on('flip2',()=>{flipped=!flipped;render()});on('reset',()=>{chess=new Chess();editing=false;selected=null;legal=[];statusMessage='';resetHistory();analyse();render()});on('back',()=>restore(cursor-1));on('forward',()=>restore(cursor+1));on('first',()=>restore(0));on('prev',()=>restore(cursor-1));on('next',()=>restore(cursor+1));on('end',()=>restore(history.length-1));document.querySelectorAll('[data-history]').forEach(b=>b.onclick=()=>{const i=+b.dataset.history;restore(i)});on('hint',()=>{showHint=!showHint;render()});on('edit',()=>{if(editing){doApply();return}editBoard=getPieces();eligibleRights=eligibleCastling();editTurn=chess.turn();editCastling=chess.fen().split(' ')[2];editing=true;selected=null;palette=null;legal=[];analysis=null;variations=[];pendingFen=null;if(searchActive)worker.postMessage('stop');statusMessage='';render()});on('clear',()=>{editBoard={};selected=null;syncCastling();render()});on('cancelEdit',()=>{editing=false;statusMessage='';analyse();render()});on('applyEdit',doApply);document.querySelectorAll('[data-palette]').forEach(b=>{b.onclick=()=>{const p=b.dataset.palette;if(p==='erase'&&selected){delete editBoard[selected];selected=null;palette=null;syncCastling()}else{palette=palette===p?null:p;selected=null}render()};b.ondragstart=e=>{if(!editing||b.dataset.palette==='erase'){e.preventDefault();return}e.dataTransfer.setData('text/plain','palette:'+b.dataset.palette);e.dataTransfer.effectAllowed='copy'}});
if(editing)document.querySelectorAll('[data-square]').forEach(el=>{el.ondragstart=e=>{if(!editBoard[el.dataset.square]){e.preventDefault();return}e.dataTransfer.setData('text/plain','board:'+el.dataset.square);e.dataTransfer.effectAllowed='move'};el.ondragend=e=>{const rect=document.querySelector('.board')?.getBoundingClientRect();if(!rect||(!e.clientX&&!e.clientY))return;const outside=e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom;if(outside&&editBoard[el.dataset.square]){delete editBoard[el.dataset.square];syncCastling();selected=null;palette=null;statusMessage='';render()}};el.ondragover=e=>{e.preventDefault();e.dataTransfer.dropEffect='move'};el.ondrop=e=>{e.preventDefault();const [source,value]=e.dataTransfer.getData('text/plain').split(':'),dest=el.dataset.square;if(source==='board'&&editBoard[value]&&value!==dest){editBoard[dest]=editBoard[value];delete editBoard[value]}else if(source==='palette'&&glyph[value])editBoard[dest]=value;else return;syncCastling();selected=null;palette=null;statusMessage='';render()}});document.getElementById('turn').onchange=e=>{editTurn=e.target.value};on('fenToggle',()=>document.getElementById('fenPanel').classList.toggle('hidden'));on('loadFen',()=>{const fen=document.getElementById('fen').value.trim();try{chess=new Chess(fen);editing=false;selected=null;legal=[];resetHistory();statusMessage='Позиция загружена.';statusError=false;analyse();render()}catch(e){statusMessage='Некорректный FEN: '+e.message;statusError=true;render()}});on('copyFen',async()=>{try{await navigator.clipboard.writeText(document.getElementById('fen').value);statusMessage='FEN скопирован.'}catch{statusMessage='Не удалось скопировать. Выделите FEN вручную.'}render()});}
function startSearch(){if(!pendingFen||!engineReady||editing)return;const fen=pendingFen;pendingFen=null;searchLines={};searchActive=true;worker.postMessage('setoption name MultiPV value '+hintCount);worker.postMessage('position fen '+fen);worker.postMessage('go depth 15')}
function analyse(){analysis=null;variations=[];pendingFen=chess.fen();if(!worker||!engineReady||editing)return;if(searchActive)worker.postMessage('stop');else startSearch()}
try{worker=new Worker('/stockfish/stockfish.js');worker.onmessage=e=>{const line=String(e.data);if(line==='uciok'){worker.postMessage('isready')}else if(line==='readyok'){engineReady=true;analyse();render()}else if(line.startsWith('bestmove')){searchActive=false;if(pendingFen)startSearch()}else if(!pendingFen&&!editing&&line.startsWith('info depth ')&&line.includes(' score ')&&line.includes(' pv ')){const depth=Number(line.match(/\bdepth (\d+)/)?.[1]), rank=Number(line.match(/\bmultipv (\d+)/)?.[1]||1), score=line.match(/\bscore (cp|mate) (-?\d+)/), pv=line.split(' pv ')[1]?.trim().split(' ');if(score&&pv&&rank<=hintCount){const value=Number(score[2])*(chess.turn()==='w'?1:-1);searchLines[rank]={depth,pv,best:pv[0],...(score[1]==='cp'?{cp:value}:{mate:value})};const count=Math.min(hintCount,chess.moves().length);if(rank===count&&Array.from({length:count},(_,i)=>searchLines[i+1]?.depth===depth).every(Boolean)){variations=Array.from({length:count},(_,i)=>searchLines[i+1]);analysis=variations[0];render()}}}};worker.onerror=()=>{statusMessage='Не удалось запустить Stockfish. Проверьте загрузку файлов движка.';statusError=true;render()};worker.postMessage('uci')}catch{statusMessage='Не удалось запустить движок.';statusError=true}
render();
