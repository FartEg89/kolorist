
const $=id=>document.getElementById(id);
const root=$('content');
const dialog=$('dialog');
const body=$('dialog-body');
let state,draft,tab='visit',toastTimer;
let pendingDraft=Promise.resolve(), nextDraft, draftTimer;
let installPrompt;
let savingVisit=false;
let reportMode='day',reportDate=today();
let visitLists=new Set();
const clone=value=>JSON.parse(JSON.stringify(value));

function el(tag,text,style) {
  const node=document.createElement(tag);
  if (text!==undefined) node.textContent=text;
  if (style) node.className=style;
  return node;
}
function box(tag,style,...children) {
  const node=el(tag,undefined,style);
  node.append(...children);
  return node;
}
const panel=(...items)=>box('div','panel stack',...items);
const actions=(...items)=>box('div','actions',...items);
const dim=text=>el('p',text,'muted');
function notify(text) {
  const toast=$('toast');
  (dialog.open?dialog:document.body).append(toast);
  toast.textContent=text;
  toast.hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{toast.hidden=true;},5000);
}
function run(control,action) {
  if (control.disabled) return;
  control.disabled=true;
  return Promise.resolve().then(action).catch(error=>notify(error.message||'Не удалось выполнить действие.')).finally(()=>{control.disabled=false;});
}
function b(text,action,style) {
  const node=el('button',text,style);
  node.type='button';
  node.onclick=()=>run(node,action);
  return node;
}
function input(name,value,options={}) {
  const node=el(options.rows?'textarea':'input');
  node.name=name;
  Object.assign(node,options);
  node.value=value??'';
  return node;
}
function choose(name,value,options) {
  const node=el('select');
  node.name=name;
  for (const [key,text] of options) {
    const option=el('option',text);
    option.value=key;
    node.append(option);
  }
  node.value=value;
  return node;
}
function label(text,field) { return box('label','',document.createTextNode(text),field); }
function form(handler,buttonText,...fields) {
  const go=el('button',buttonText,'primary');
  go.type='submit';
  const node=box('form','stack',...fields,go);
  node.onsubmit=event=>{
    event.preventDefault();
    run(go,()=>handler(Object.fromEntries(new FormData(node)),node));
  };
  return node;
}
function details(title,contents,opened=false) {
  const node=box('details','',el('summary',title),contents);
  node.open=opened;
  return node;
}
function show(title,...items) {
  $('dialog-title').textContent=title;
  body.replaceChildren(...items);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop=0;
  body.scrollTop=0;
}
function confirm(title,text,accept,labelText='Подтвердить') {
  show(title,box('div','stack',dim(text),actions(b('Отмена',()=>dialog.close()),b(labelText,accept,'danger'))));
}
function jump(next) {
  if (savingVisit) return;
  tab=next;
  render();
  root.scrollTop=0;
}
async function write(update,clearDraft=false) {state=await change(update,clearDraft);}
function remember() {
  nextDraft=clone(draft);
  clearTimeout(draftTimer);
  draftTimer=setTimeout(flushDraft,220);
}
function flushDraft() {
  clearTimeout(draftTimer);
  if (!nextDraft) return pendingDraft;
  const snapshot=nextDraft;
  nextDraft=null;
  pendingDraft=saveDraft(snapshot);
  pendingDraft.catch(()=>notify('Черновик не записался. Проверьте свободное место или откройте кабинет заново.'));
  return pendingDraft;
}
document.addEventListener('visibilitychange',()=>{if (document.visibilityState==='hidden' && nextDraft) flushDraft();});
window.addEventListener('pagehide',()=>{if(nextDraft) flushDraft();});
function freshDraft() {
  const p=state.preferences;
  return {...blankVisit(),work:p.defaultWork,amount:p.defaultAmount||'',type:p.defaultType,target:p.defaultTarget};
}
async function setDraft(next) {
  // Переход между черновиками показываем после того, как он сохранён.
  clearTimeout(draftTimer);
  nextDraft=null;
  pendingDraft=saveDraft(clone(next));
  await pendingDraft;
  draft=next;
  visitLists=new Set();
  dialog.close();
  jump('visit');
}
const discountFields = row => box('div','duo',
  label('Размер',input('amount',row.amount,{inputMode:'decimal',placeholder:'0'})),
  label('Единица',choose('type',row.type,[['%','%'],['₽','₽']])),
  label('Применить к',choose('target',row.target,[['работа','Работе'],['весь_чек','Всему чеку']])));
function personLabel() { return draft.name||'Без клиента'; }
function setPerson(person) {
  const defaults=freshDraft();
  const destination=person?.name||'Без клиента';
  const apply=visit=>setDraft(withVisitClient(visit,person,defaults));
  if (draft.client===(person?.id||'')) {
    if (!draft.editing && draft.name!==(person?.name||'')) return apply(draft);
    dialog.close();
    return;
  }
  if (draft.editing) {
    confirm('Изменить клиента в сохранённом визите?',
      'После сохранения визит будет связан с «'+destination+'». Формула, заметка, расходники и сумма сохранятся.',
      ()=>apply(draft),'Изменить клиента');
    return;
  }
  const current=state.clients.find(row=>row.id===draft.client);
  if ((draft.client||draft.recipe||draft.note) && visitHasContent(draft,defaults,clientDiscount(current,defaults))) {
    show('Сменить клиента в черновике?',
      dim('В визите для «'+personLabel()+'» уже есть данные. Новый клиент — «'+destination+'».'),
      dim('При переносе расчёт скидки возьмётся из карточки нового клиента или настроек кабинета.'),
      box('div','stack',b('Начать новый визит',()=>apply({...defaults,date:draft.date}),'primary'),
        actions(b('Отмена',()=>dialog.close()),b('Перенести данные визита',()=>apply(draft)))));
    return;
  }
  return apply(draft);
}
function chooseClient() {
  const search=input('search','',{type:'search',placeholder:'Имя или телефон'});
  const results=box('div','stack');
  function list() {
    const matching=state.clients.filter(row=>matchingClient(row,search.value)).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
    results.replaceChildren(...matching.slice(0,30).map(row=>{
      const choice=b(row.name,()=>setPerson(row),'client-option');
      if (row.phone) choice.append(el('span',row.phone,'muted'));
      return choice;
    }));
    if (!matching.length) results.append(dim(search.value.trim()?'Никого не нашли.':'Здесь появятся ваши клиенты.'));
    if (matching.length>30) results.append(dim('Уточните поиск, чтобы найти нужного клиента.'));
  }
  search.oninput=list;
  list();
  show('Кто пришёл?',box('div','stack',label('Найти клиента',search),
    actions(b('Без клиента',()=>setPerson(null)),b('Новый клиент',()=>clientForm(null,true),'primary')),results));
}
function redrawInPlace() {
  const offset=root.scrollTop;
  dialog.close();
  render();
  root.scrollTop=offset;
}

function groupStepForm() {
  const preferences=state.preferences;
  const controls=Object.entries(stepKeys).map(([unit,key])=>{
    const field=input(key,quantityFormat.format(preferences[key]).replace(/\s/g,''),{inputMode:'decimal',required:true,maxLength:12});
    return [unit,key,field];
  });
  show('Шаги расходников',dim('Это прибавка или убавка за одно нажатие. Например, шаг 5 г превращает 8 г в 13 г. Поле количества принимает любое точное значение.'),
    form(async fields=>{
      const steps=Object.fromEntries(controls.map(([,key])=>[key,stepValue(fields[key])]));
      await write(data=>({...data,preferences:{...data.preferences,...steps}}));
      redrawInPlace();
      notify('Шаги групп сохранены');
    },'Сохранить шаги',...controls.map(([unit,,field])=>label(units[unit]+' ('+unit+')',field)),
    b('Подставить 5 г, 1 дозу, 1 шт.',()=>{
      const defaults=defaultPreferences();
      for (const [,key,field] of controls) field.value=defaults[key];
    })));
}

function itemStepForm(row) {
  const current=state.materials.find(item=>item.id===row.id);
  if (!current) return;
  const field=input('step',current.step??'',{inputMode:'decimal',maxLength:12});
  const save=async value=>{
    await write(data=>({...data,revised:true,materials:data.materials.map(item=>{
      if (item.id!==current.id) return item;
      const updated={...item};
      if (value) updated.step=value;
      else delete updated.step;
      return updated;
    })}));
    redrawInPlace();
    notify(value?'Свой шаг сохранён':'Включён шаг группы');
  };
  show('Шаг: '+current.name,dim('Шаг группы — '+quantityFormat.format(state.preferences[stepKeys[current.unit]])+' '+current.unit+'.'),
    form(fields=>save(fields.step.trim()?stepValue(fields.step):0),
      'Сохранить шаг',label('Свой шаг, '+current.unit,field),b('Использовать шаг группы',()=>save(0))));
}

function materialList(output) {
  const result=box('div','stack');
  const active=new Map(state.materials.filter(row=>row.active).map(row=>[row.id,row]));
  const catalog=new Map(state.materials.map(row=>[row.id,row]));
  const rowsByGroup=[];
  const search=input('material-query','',{type:'search',placeholder:'Название или описание'});
  const filter=choose('material-visit-filter',state.preferences.visitMaterialFilter,[['all','Все расходники'],['favorites','Избранное и введённые']]);
  const noMatches=dim('Подходящих расходников нет.');
  noMatches.hidden=true;
  for (const snap of draft.original) {
    active.set(snap.id,draft.refresh?(catalog.get(snap.id)||snap):snap);
  }
  for (const [unit,name] of Object.entries(units)) {
    const rows=[...active.values()].filter(row=>row.unit===unit).sort(materialOrder);
    if (!rows.length) continue;
    const overview=()=>{
      const selected=rows.map(row=>[row.name,Number(String(draft.qty[row.id]??'').replace(',','.'))]).filter(row=>row[1]>0&&Number.isFinite(row[1]));
      if (!selected.length) return [name,rows.slice(0,3).map(row=>row.name).join(', ')];
      const total=selected.reduce((sum,row)=>sum+row[1],0);
      return [name+' · '+quantityFormat.format(total)+' '+unit,selected.slice(0,3).map(row=>row[0]+' '+quantityFormat.format(row[1])+' '+unit).join(', ')];
    };
    const summary=()=>overview().join(' · ');
    const items=box('div','stack');
    const entries=[];
    let group;
    for (const row of rows) {
      const current=catalog.get(row.id);
      const effectiveStep=materialStep(current||row);
      const field=input('qty',Object.hasOwn(draft.qty,row.id)?draft.qty[row.id]:'',{inputMode:'decimal',placeholder:'0',maxLength:16});
      field.setAttribute('aria-label',row.name+', количество');
      const update=()=>{
        if (field.value.trim()) draft.qty[row.id]=field.value;
        else delete draft.qty[row.id];
        group.firstChild.textContent=summary();
        remember();
        output();
      };
      field.oninput=update;
      const step=sign=>{
        const next=fixed(field.value,'Количество',100000,3)+sign*fixed(effectiveStep,'Шаг',10000,3);
        field.value=Math.min(100000000,Math.max(0,next))/1000;
        update();
      };
      const minus=b('−',()=>step(-1)),plus=b('+',()=>step(1));
      minus.setAttribute('aria-label','Уменьшить количество: '+row.name);
      plus.setAttribute('aria-label','Увеличить количество: '+row.name);
      const stepLabel='Шаг '+quantityFormat.format(effectiveStep)+' '+unit;
      const canChangeStep=current && !current.superseded;
      const stepControl=canChangeStep?b(stepLabel,()=>itemStepForm(current),'step-link'):dim(stepLabel);
      if (canChangeStep) stepControl.setAttribute('aria-label','Изменить шаг: '+row.name);
      const prices=unitPrice(row.retail)+' клиенту за 1 '+unit
        +(state.preferences.showMaterialCost?' · '+unitPrice(row.cost)+' закупка':'');
      const card=box('div','item',box('div','item-description',el('strong',(current?.favorite?'★ ':'')+row.name),
        dim([row.description,prices].filter(Boolean).join(' · '))),box('div','item-controls',box('div','qty',minus,field,plus),stepControl));
      items.append(card);
      entries.push({card,field,row,favorite:current?.favorite});
    }
    group=details(summary(),items,visitLists.has(unit)||overview()[0]!==name||state.preferences.expandMaterials);
    group.ontoggle=()=>group.open?visitLists.add(unit):visitLists.delete(unit);
    rowsByGroup.push({group,entries});
    result.append(group);
  }
  if (rowsByGroup.length) {
    const applyFilter=()=>{
      const query=search.value.trim().toLocaleLowerCase('ru');
      let matched=false;
      for (const {group,entries} of rowsByGroup) {
        let visible=false;
        for (const {card,field,row,favorite} of entries) {
          const chosen=Boolean(field.value.trim());
          card.hidden=(!chosen && filter.value==='favorites' && !favorite)
            || (!chosen && query && !(row.name+' '+(row.description||'')).toLocaleLowerCase('ru').includes(query));
          if (!card.hidden) visible=true;
        }
        group.hidden=!visible;
        if (visible && (query || filter.value==='favorites')) group.open=true;
        matched||=visible;
      }
      noMatches.hidden=matched;
    };
    search.oninput=applyFilter;
    filter.onchange=applyFilter;
    result.prepend(box('div','duo',label('Поиск',search),label('Показать',filter)),noMatches);
    applyFilter();
  }
  for (const id of Object.keys(draft.qty).filter(id=>!active.has(id))) result.append(b('Убрать недоступный расходник',()=>{
    delete draft.qty[id];
    remember();
    render();
  }));
  if (!result.children.length) result.append(dim('Расходники можно добавить во вкладке «Ещё».'));
  return result;
}
function editVisit(row) {
  const open=()=>setDraft({...blankVisit(),id:row.id,editing:row.created,baseRevision:row.revision??1,date:row.date,
    client:row.client,name:row.name,work:row.work/100,note:row.note,recipe:row.recipe,
    type:row.type,target:row.target,amount:row.amount,original:row.items,qty:Object.fromEntries(row.items.map(x=>[x.id,x.qty]))});
  if ((!draft.editing || draft.id!==row.id) && hasDraft()) confirm('Открыть визит?','Текущий черновик будет заменён.',open,'Открыть');
  else return open();
}
function hasDraft() {
  const defaults=freshDraft();
  return Boolean(draft.editing||draft.client||draft.date!==defaults.date||visitHasContent(draft,defaults,discount(defaults)));
}
function historyToDraft(row,person) {
  const defaults=freshDraft();
  const repeat=repeatVisitMaterials(row.items,state.materials);
  const open=()=>{
    const next=withVisitClient({...defaults,date:draft.date,recipe:row.recipe,work:row.work/100,qty:repeat.qty},person,defaults);
    if (repeat.skipped.length) next.skippedMaterials=repeat.skipped;
    return setDraft(next);
  };
  const replacesDraft=Boolean(draft.editing||visitHasContent(draft,defaults,clientDiscount(person,defaults)));
  if (repeat.skipped.length) {
    show('Проверьте расходники перед повтором',
      dim('Эти позиции в архиве или сменили единицу измерения. Добавьте актуальные позиции вручную.'),
      skippedMaterialsList(repeat.skipped),
      ...(replacesDraft?[dim('Текущий черновик будет заменён.')]:[]),
      actions(b('Отмена',()=>dialog.close()),b('Продолжить повтор',open,'primary')));
  } else if (replacesDraft) confirm('Заполнить новый визит?','Текущий черновик будет заменён.',open,'Заполнить');
  else return open();
}
function copyVisitFormula(row,person) {
  const defaults=freshDraft();
  const sameVisit=!draft.editing && draft.client===person.id;
  const copy=async ()=>{
    const next=sameVisit?draft:withVisitClient({...defaults,date:draft.date},person,defaults);
    await setDraft({...next,recipe:row.recipe});
    notify('Формула от '+showDate(row.date)+' перенесена');
  };
  if (sameVisit && draft.recipe && draft.recipe!==row.recipe) {
    confirm('Заменить формулу?', 'В черновик попадёт формула от '+showDate(row.date)+'.',copy,'Заменить формулу');
  } else if (!sameVisit && hasDraft()) {
    confirm('Открыть новый визит с формулой?', 'Текущий черновик будет заменён. Выбранная дата сохранится.',copy,'Открыть новый визит');
  } else return copy();
}
function skippedMaterialsList(rows) {
  return box('ul','check-list',...rows.map(row=>el('li',row.name+' · '+quantityFormat.format(row.qty)+' '+row.unit)));
}
function visitPage() {
  const title=el('h1',draft.editing?'Редактирование визита':'Новый визит');
  const header=box('div','head',title);
  if (draft.editing) header.append(b('Отменить правку',()=>confirm('Закрыть правку?','Изменения черновика будут удалены.',
    ()=>setDraft(freshDraft()),'Закрыть')));
  const selected=state.clients.find(x=>x.id===draft.client);
  const person=panel(box('div','row',el('strong',personLabel()),b(draft.client?'Сменить клиента':'Выбрать клиента',chooseClient)));
  const historyActions=box('div','actions visit-history-actions');
  const refreshHistoryActions=()=>{
    const history=visitSources(state.visits,selected?.id,draft.date);
    historyActions.replaceChildren();
    if (history.previous) historyActions.append(b('Повторить прошлый визит',()=>historyToDraft(history.previous,selected)));
    if (history.formula) historyActions.append(b('Последняя формула окрашивания',()=>copyVisitFormula(history.formula,selected)));
    historyActions.hidden=!historyActions.childElementCount;
  };
  if (selected && !draft.editing) {
    refreshHistoryActions();
    person.append(historyActions);
  }
  const work=input('work',draft.work,{inputMode:'decimal',placeholder:'0'});
  const day=input('date',draft.date,{type:'date',required:true});
  const recipe=input('recipe',draft.recipe,{rows:3,maxLength:5000,placeholder:'Например, 7.1 + оксид 3%'});
  const note=input('note',draft.note,{rows:2,maxLength:3000});
  const amount=el('strong','0 ₽','amount'),fund=el('span'),net=el('span'),saving=el('p','','muted');
  amount.setAttribute('aria-live','polite');
  const error=el('p','','danger');
  error.hidden=true;
  const update=()=>{
    try {
      const bill=calculate(draft,state.materials);
      amount.textContent=money(bill.total);
      fund.textContent='На закупку '+money(bill.fund);
      net.textContent='После себестоимости '+money(bill.net);
      net.classList.toggle('danger',bill.net<0);
      saving.textContent=bill.saving?'Скидка '+money(bill.saving):'';
      saving.hidden=!bill.saving;
      error.hidden=true;
    } catch(e) {
      error.textContent=e.message;
      error.hidden=false;
      amount.textContent='—';
      fund.textContent='';
      net.textContent='';
      saving.hidden=true;
    }
  };
  const amounts=box('aside','bill',box('div','summary',el('strong','Итог чека'),amount),box('div','row',fund,net),saving,error);
  const recipes=details('Формула окрашивания и заметка',box('div','stack',label('Формула',recipe),label('Заметка',note)),Boolean(draft.recipe||draft.note||state.preferences.expandRecipe));
  const discounts=details('Скидка',discountFields(draft),Boolean(draft.amount)||state.preferences.expandDiscount);
  const missing=draft.skippedMaterials?.length?box('div','notice stack',el('strong','Проверьте расходники из прошлого визита'),
    skippedMaterialsList(draft.skippedMaterials),b('Отметить проверенными',()=>{
      delete draft.skippedMaterials;
      remember();
      missing.remove();
    })):null;
  const materials=box('div','stack',box('div','head',el('h2','Расходники'),b('Шаги +/−',groupStepForm)),
    ...(missing?[missing]:[]),materialList(update));
  if (draft.editing && draft.original.length) materials.append(b(draft.refresh?'Вернуть цены визита':'Обновить цены в этом визите',()=>{
    const apply=()=>{draft.refresh=!draft.refresh;remember();dialog.close();render();};
    if (draft.refresh) apply();
    else confirm('Обновить цены?','Будут использованы текущие цены справочника.',apply,'Обновить');
  }));
  const visitForm=form(async ()=>{
    const savingDraft=clone(draft);
    savingVisit=true;
    visitForm.inert=true;
    let saved;
    try {
      await flushDraft().catch(()=>{});
      await write(data=>{
        const current=data.visits.find(v=>v.id===savingDraft.id);
        if (savingDraft.editing) {
          requireThat(current && current.created===savingDraft.editing &&
            (current.revision??1)===(savingDraft.baseRevision??1),'Визит изменился. Откройте его заново из итогов.');
        } else requireThat(!current,'Этот визит уже сохранён.');
        const math=calculate(savingDraft,data.materials);
        requireThat(savingDraft.editing || String(savingDraft.work).trim() || math.items.length
          || savingDraft.recipe.trim() || savingDraft.note.trim(), 'Введите стоимость работы, расходники или формулу.');
        saved={...math,id:savingDraft.id,date:date(savingDraft.date),client:savingDraft.client,name:savingDraft.name,
          recipe:savingDraft.recipe.trim(),note:savingDraft.note.trim(),created:current?.created||new Date().toISOString(),
          revision:current?(current.revision??1)+1:1};
        return {...data,draft:null,visits:data.visits.filter(v=>v.id!==saved.id).concat(saved)};
      },true);
    } finally {
      savingVisit=false;
      visitForm.inert=false;
    }
    draft=freshDraft();
    visitLists=new Set();
    if (savingDraft.editing) reportDate=saved.date;
    jump(savingDraft.editing?'report':'visit');
    notify('Визит сохранён · '+money(saved.total));
  },draft.editing?'Сохранить изменения':'Сохранить визит',person,box('div','panel visit-basics',label('Стоимость работы, ₽',work),label('Дата',day)),materials,recipes,discounts,amounts);
  visitForm.id='visit-form';
  const submit=visitForm.lastChild;
  submit.setAttribute('form',visitForm.id);
  amounts.append(submit);
  const dock=$('visit-dock');
  dock.replaceChildren(amounts);
  dock.hidden=false;
  visitForm.oninput=event=>{
    if (['work','date','recipe','note','amount','target','type'].includes(event.target.name)) {
      draft[event.target.name]=event.target.value;
      remember();
      if (event.target===day && selected && !draft.editing) refreshHistoryActions();
      if (['work','amount','target','type'].includes(event.target.name)) update();
    }
  };
  update();
  return box('section','visit-page',header,visitForm);
}
function clientForm(existing=null,pick=false) {
  const row=existing||{id:uid(),name:'',phone:'',note:'',benefit:false,...discount({})};
  const benefit=input('benefit','yes',{type:'checkbox',checked:row.benefit});
  const discountBox=discountFields(row);
  discountBox.hidden=!benefit.checked;
  benefit.onchange=()=>{discountBox.hidden=!benefit.checked;};
  show(existing?'Изменить карточку':'Новый клиент',form(async fields=>{
    requireThat(fields.name.trim(),'Укажите имя клиента.');
    const record={id:row.id,name:fields.name.trim(),phone:fields.phone.trim(),note:fields.note.trim(),benefit:benefit.checked,...discount(fields)};
    await write(data=>({...data,clients:data.clients.filter(x=>x.id!==record.id).concat(record)}));
    if (pick) await setPerson(record);
    else {
      dialog.close();
      render();
    }
    notify('Клиент сохранён');
  },'Сохранить клиента',label('Имя',input('name',row.name,{maxLength:120,required:true})),
  label('Телефон',input('phone',row.phone,{type:'tel',maxLength:60})),label('Заметка',input('note',row.note,{rows:2,maxLength:2000})),
  label('Индивидуальная скидка',benefit),discountBox));
}
function clientCard(row) {
  const history=state.visits.filter(x=>x.client===row.id).sort(newest);
  const description=box('div','stack',el('p',row.phone||'Телефон не указан'));
  if (row.note) description.append(el('p',row.note,'prewrap'));
  if (row.benefit) description.append(dim('Скидка '+row.amount+' '+row.type+(row.target==='работа'?' на работу':' на весь чек')));
  description.append(actions(b('Изменить',()=>clientForm(row)),b('Удалить',()=>confirm('Удалить клиента?',
    'Сохранённые визиты и формулы останутся в итогах.',async ()=>{
      await write(data=>({...data,clients:data.clients.filter(x=>x.id!==row.id)}));
      if (draft.client===row.id && !draft.editing) {
        draft={...draft,client:'',name:''};
        remember();
      }
      dialog.close();
      render();
      notify('Клиент удалён');
    },'Удалить'),'danger')));
  const host=box('div','stack');
  if (!history.length) host.append(dim('Визитов пока нет.'));
  appendPages(host,history,visit=>box('article','record',el('strong',showDate(visit.date)+' · '+money(visit.total)),
    el('p',visit.recipe||'Формула не записана.','prewrap'),actions(
      b('Открыть визит',()=>editVisit(visit)),...(visit.recipe?[b('Копировать формулу',()=>copyVisitFormula(visit,row))]:[])))); 
  show(row.name,box('div','stack',description,el('h3','История визитов'),host));
}
function appendPages(host,records,renderRow) {
  let offset=0;
  function page() {
    host.append(...records.slice(offset,offset+30).map(renderRow));
    offset+=30;
    if (offset<records.length) host.append(b('Показать ещё',()=>{
      host.lastElementChild.remove();
      page();
    }));
  }
  page();
}
function clientsPage() {
  const search=input('search','',{type:'search',placeholder:'Имя или телефон'});
  const results=box('div','stack');
  function showMatches() {
    const rows=state.clients.filter(row=>matchingClient(row,search.value)).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
    results.replaceChildren();
    if (!rows.length) results.append(panel(dim(search.value.trim()?'Никого не нашли.':'Добавьте первого клиента, чтобы хранить его формулы и историю.')));
    appendPages(results,rows,row=>box('article','record',box('div','row',box('div','',el('strong',row.name),dim(row.phone||'Телефон не указан')),
      b('Карточка',()=>clientCard(row)))));
  }
  search.oninput=showMatches;
  showMatches();
  return box('section','',box('div','head',el('h1','Клиенты'),b('Добавить',()=>clientForm(),'primary')),label('Поиск',search),results);
}
function visitCard(row) {
  const controls=actions(b('Изменить',()=>editVisit(row)),b('Удалить',()=>confirm('Удалить визит?',
    'Визит за '+showDate(row.date)+' исчезнет из истории и итогов.',async ()=>{
      await flushDraft().catch(()=>{});
      await write(data=>{
        const current=data.visits.find(x=>x.id===row.id);
        requireThat(current && current.created===row.created && (current.revision??1)===(row.revision??1),
          'Визит изменился. Откройте списки заново перед удалением.');
        return {...data,visits:data.visits.filter(x=>x.id!==row.id)};
      },draft.id===row.id);
      if (draft.id===row.id) draft=freshDraft();
      dialog.close();
      render();
      notify('Визит удалён');
    },'Удалить'),'danger'));
  show(row.name||'Визит без клиента',box('div','stack',dim(showDate(row.date)),panel(
    box('div','row',el('strong','Чек'),el('strong',money(row.total))),
    dim('Себестоимость '+money(row.fund)+' · после себестоимости '+money(row.net))),
    panel(box('div','row',el('span','Работа'),el('b',money(row.work))),
      ...(row.saving?[box('div','row',el('span','Скидка'),el('b',money(row.saving)))]:[]),
      ...(row.items.length?[el('h3','Расходники'),skippedMaterialsList(row.items)]:[])),
    ...(row.recipe?[el('p',row.recipe,'prewrap')]:[]),...(row.note?[el('p',row.note,'prewrap')]:[]),controls));
}
function reportPeriod() {
  const modes=box('div','segments',...([['day','День'],['month','Месяц']].map(([value,title])=>{
    const button=b(title,()=>{reportMode=value;render();});
    button.setAttribute('aria-pressed',String(reportMode===value));
    return button;
  })));
  const selectDate=value=>{
    reportDate=date(value);
    render();
  };
  let fields;
  if (reportMode==='month') {
    const monthNames=new Intl.DateTimeFormat('ru-RU',{month:'long',timeZone:'UTC'});
    const months=Array.from({length:12},(_,index)=>[String(index+1).padStart(2,'0'),monthNames.format(new Date(Date.UTC(2000,index,1)))]);
    const month=choose('period-month',reportDate.slice(5,7),months);
    const year=input('period-year',reportDate.slice(0,4),{inputMode:'numeric',maxLength:4});
    const update=()=>{try {selectDate(year.value+'-'+month.value+'-01');} catch(error) {notify(error.message);}};
    month.onchange=year.onchange=update;
    fields=box('div','period-fields',label('Месяц',month),label('Год',year));
  } else {
    const day=input('period-date',reportDate,{type:'date',min:'1900-01-01',max:'2199-12-31'});
    day.onchange=()=>{try {selectDate(day.value);} catch(error) {notify(error.message);}};
    fields=label('Дата',day);
  }
  const move=(offset,title,mark)=>{
    const value=shiftPeriod(reportDate,reportMode,offset);
    const button=b(mark,()=>selectDate(value),'icon-button');
    button.setAttribute('aria-label',title);
    button.disabled=value<'1900-01-01'||value>'2199-12-31';
    return button;
  };
  const arrows=box('div','period-arrows',
    move(-1,reportMode==='month'?'Предыдущий месяц':'Предыдущий день','‹'),
    b(reportMode==='month'?'Текущий месяц':'Сегодня',()=>selectDate(today())),
    move(1,reportMode==='month'?'Следующий месяц':'Следующий день','›'));
  return box('div','panel period-controls',modes,fields,arrows);
}
function reportPage() {
  const result=report(state,reportMode==='day'?reportDate:reportDate.slice(0,7));
  const metric=(title,value,negative=false,featured=false)=>box('div',featured?'panel featured':'panel',dim(title),el('b',value,negative?'danger':''));
  const totals=box('div','metrics report-totals',metric('Выручка по визитам',money(result.total),false,true),
    metric('После себестоимости',money(result.net),result.net<0,true),
    metric('Выручка минус закупки',money(result.afterPurchases),result.afterPurchases<0,true));
  const metrics=box('div','metrics report-fund',
    metric('Себестоимость материалов',money(result.fund)),metric('Потрачено на закупки',money(result.expenses)),
    metric('Фонд за период',money(result.balance)+(result.balance<0?' · перерасход':''),result.balance<0),
    metric('Фонд за всё время',money(result.all)+(result.all<0?' · перерасход':''),result.all<0));
  const history=box('div','stack');
  if (!result.visits.length) history.append(panel(dim('За этот период визитов пока нет.')));
  appendPages(history,result.visits,row=>box('article','record',box('div','row',box('div','',el('strong',row.name||'Без клиента'),
    dim(showDate(row.date)+' · '+money(row.total))),b('Открыть',()=>visitCard(row)))));
  return box('section','report-page',el('h1','Итоги'),reportPeriod(),
    totals,box('section','',el('h2','Фонд закупок'),metrics),
    dim('Визитов: '+result.visits.length+' · средний чек '+money(result.average)),el('h2','Визиты периода'),history);
}
function purchaseForm(existing) {
  show(existing?'Редактировать закупку':'Новая закупка',form(async fields=>{
    const row={id:existing?.id||uid(),date:date(fields.date),supplier:fields.supplier.trim(),note:fields.note.trim(),
      total:fixed(fields.total,'Сумма',10000000)};
    requireThat(row.total>0,'Укажите сумму больше нуля.');
    await write(data=>({...data,purchases:data.purchases.filter(item=>item.id!==row.id).concat(row)}));
    dialog.close();
    render();
    notify('Закупка сохранена');
  },'Сохранить закупку',
    label('Сумма, ₽',input('total',existing?existing.total/100:'',{inputMode:'decimal',required:true})),label('Дата',input('date',existing?.date||today(),{type:'date',required:true})),
    label('Поставщик',input('supplier',existing?.supplier||'',{maxLength:120})),label('Описание',input('note',existing?.note||'',{rows:2,maxLength:1000}))));
}
function purchasesPage() {
  const list=box('div','stack');
  const purchases=state.purchases.slice().sort(newest);
  if (!purchases.length) list.append(panel(dim('Закупок пока нет.')));
  appendPages(list,purchases,row=>box('article','record',box('div','row',el('strong',row.supplier||'Закупка'),el('strong',money(row.total))),
    dim(showDate(row.date)),...(row.note?[el('p',row.note,'prewrap')]:[]),
    actions(b('Изменить закупку',()=>purchaseForm(row)),b('Удалить закупку',()=>confirm('Удалить закупку?',money(row.total)+' за '+showDate(row.date),async ()=>{
      await write(data=>({...data,purchases:data.purchases.filter(x=>x.id!==row.id)}));
      dialog.close();
      render();
      notify('Закупка удалена');
    },'Удалить'),'danger'))));
  return box('section','',box('div','head',el('h1','Закупки'),b('Добавить',()=>purchaseForm(),'primary')),list);
}
function materialForm(existing) {
  const maxOrder=state.materials.reduce((max,item)=>Math.max(max,item.order||0),0);
  const row=existing||{id:uid(),name:'',unit:'г',cost:'',retail:'',active:true,order:Math.min(100000,maxOrder+1)};
  const unit=choose('unit',row.unit,[['г','Граммы (г)'],['доза','Дозы'],['шт','Штуки (шт.)']]);
  const decimal=(name,value,options={})=>input(name,value,{inputMode:'decimal',maxLength:16,...options});
  const cost=decimal('cost',row.cost,{required:true,placeholder:'0,00'});
  const retail=decimal('retail',row.retail,{required:true,placeholder:'0,00'});
  const step=decimal('step',row.step,{placeholder:'Шаг группы'});
  const packaging=decimal('packaging',row.calculator?.packaging);
  const capacity=decimal('capacity',row.calculator?.capacity);
  const markup=decimal('markup',row.calculator?.markup,{placeholder:'0'});
  const costLabel=label('',cost),retailLabel=label('',retail),capacityLabel=label('',capacity),stepLabel=label('',step);
  const note=dim('');
  const preview=el('p','','material-preview');
  preview.setAttribute('aria-live','polite');
  const favorite=input('favorite','on',{type:'checkbox',checked:row.favorite===true});
  const byUnit=[cost,retail,step,capacity];
  let previousUnit=unit.value;
  const unitFields=new Map();
  const changed=()=>Boolean(existing && unit.value!==row.unit);
  const update=()=>{
    costLabel.firstChild.textContent='Закупка за 1 '+unit.value+', ₽';
    retailLabel.firstChild.textContent='Клиенту за 1 '+unit.value+', ₽';
    capacityLabel.firstChild.textContent='В упаковке, '+unit.value;
    stepLabel.firstChild.textContent='Свой шаг +/−, '+unit.value;
    const group=quantityFormat.format(state.preferences[stepKeys[unit.value]]);
    step.placeholder='Шаг группы: '+group;
    note.hidden=!changed();
    note.textContent=changed()?'Укажите цены для новой единицы. Старые визиты сохранят свою единицу и сумму.':'';
    try {
      preview.textContent=cost.value.trim() && retail.value.trim() ?
        'За 1 '+unit.value+': '+unitPrice(price(cost.value,'Закупочная цена'))+' закупка · '+unitPrice(price(retail.value,'Цена клиенту'))+' клиенту'
        : 'Введите обе цены за 1 '+unit.value+'. Если цена нулевая, введите 0.';
    } catch {preview.textContent='Проверьте цены. Можно использовать запятую или точку.';}
  };
  unit.onchange=()=>{
    unitFields.set(previousUnit,byUnit.map(field=>field.value));
    if (existing || previousUnit!==row.unit || unitFields.has(unit.value)) {
      const values=unitFields.get(unit.value)||[];
      byUnit.forEach((field,index)=>{field.value=values[index]??'';});
    } else {
      capacity.value='';
      step.value='';
    }
    previousUnit=unit.value;
    update();
  };
  cost.oninput=retail.oninput=update;
  update();
  const calculator=details('Калькулятор упаковки',box('div','stack',
    label('Цена упаковки, ₽',packaging),capacityLabel,
    b('Подставить цену закупки',()=>{cost.value=priceFromPackage(packaging.value,capacity.value);update();}),
    label('Наценка, %',markup),b('Подставить цену клиенту',()=>{retail.value=priceWithMarkup(cost.value,markup.value);update();})));
  const save=form(async fields=>{
    requireThat(fields.name.trim(),'Укажите название расходника.');
    requireThat(Object.hasOwn(units,fields.unit),'Выберите единицу измерения.');
    requireThat(fields.cost.trim() && fields.retail.trim(),'Укажите обе цены. Для бесплатной позиции введите 0.');
    if (changed() && Object.hasOwn(draft.qty,row.id) && !draft.original.some(item=>item.id===row.id)) {
      requireThat(!String(draft.qty[row.id]).trim() || fixed(draft.qty[row.id],'Количество',100000,3)===0,
        'Этот расходник уже введён в черновике. Сохраните визит или уберите количество, затем смените единицу.');
    }
    const editedStep=fields.step.trim()?stepValue(fields.step):0;
    const record={...row,name:fields.name.trim(),unit:fields.unit,cost:price(fields.cost,'Цена закупки'),
      retail:price(fields.retail,'Цена клиенту'),description:fields.description.trim(),favorite:fields.favorite==='on',
      order:materialOrderValue(fields.order),calculator:materialCalculator(fields)};
    if (editedStep>0) record.step=editedStep;
    else delete record.step;
    const replacementId=changed()?uid():row.id;
    await write(data=>({...data,materials:changeMaterial(data.materials,record,replacementId),revised:true}));
    redrawInPlace();
    notify(changed()?'Единица изменена. Старые визиты сохранены.':'Расходник сохранён');
  },'Сохранить изменения',
  box('section','editor-section',label('Название',input('name',row.name,{required:true,maxLength:120})),
    label('Единица измерения',unit),note,label('Краткое описание',input('description',row.description,{maxLength:160,placeholder:'Например, оттенок 7.1'}))),
  box('section','editor-section',el('h3','Цены'),box('div','duo',costLabel,retailLabel),preview,calculator),
  box('section','editor-section',el('h3','Шаг и порядок'),box('div','duo',stepLabel,
    label('Позиция в списке',input('order',row.order??0,{inputMode:'numeric',maxLength:6,required:true}))),
  dim('Пустое поле шага использует шаг группы. Меньшая позиция поднимает расходник выше при ручной сортировке.'),
  label('В избранное',favorite)));
  const toggle=async ()=>{
    await write(data=>({...data,materials:data.materials.map(item=>item.id===row.id&&!item.superseded?{...item,active:!row.active}:item)}));
    redrawInPlace();
    notify(row.active?'Расходник в архиве':'Расходник возвращён');
  };
  show(existing?'Редактировать расходник':'Новый расходник',box('div','material-editor stack',save,...(existing?[b(
    row.active?'Архивировать':'Вернуть из архива',
    ()=>row.active?confirm('Архивировать расходник?','Цены в прежних визитах сохранятся.',toggle,'Архивировать'):toggle(),row.active?'danger':'')]:[])));
}
function materialOrder(a,b) {
  return Number(b.active===true)-Number(a.active===true) || Number(b.favorite===true)-Number(a.favorite===true)
    || (state.preferences.materialSort==='name'?a.name.localeCompare(b.name,'ru'):(a.order||0)-(b.order||0));
}
function materialStep(row) {return row.step || state.preferences[stepKeys[row.unit]];}
function materialsPage() {
  const head=box('div','head',el('h1','Расходники'),b('Добавить',()=>materialForm(),'primary'));
  const list=box('div','stack');
  const query=input('search','',{type:'search',placeholder:'Название или описание'});
  const favorites=input('favorites','on',{type:'checkbox'});
  const group=choose('catalog-group','all',[['all','Все группы'],...Object.entries(units)]);
  const availability=choose('catalog-active','active',[['all','Все'],['active','Рабочие'],['archive','Архив']]);
  const refresh=()=>{
    const text=query.value.trim().toLocaleLowerCase('ru');
    const rows=state.materials.filter(row=>(!favorites.checked || row.favorite) &&
      (group.value==='all' || row.unit===group.value) &&
      (availability.value==='all' || row.active===(availability.value==='active')) &&
      (row.name+' '+(row.description||'')).toLocaleLowerCase('ru').includes(text)).sort(materialOrder);
    list.replaceChildren();
    if (!rows.length) list.append(dim('Подходящих расходников нет.'));
    const priceTile=(title,value)=>box('div','material-price',dim(title),el('strong',unitPrice(value)));
    appendPages(list,rows,row=>box('article','record material-card',
      box('div','row',el('strong',(row.favorite?'★ ':'')+row.name),el('span',row.unit,'unit-tag')),
      ...(row.description?[dim(row.description)]:[]),
      box('div','material-prices',priceTile('Закупка за 1 '+row.unit,row.cost),priceTile('Клиенту за 1 '+row.unit,row.retail)),
      box('div','row',dim(row.superseded?'Предыдущая единица':row.active?'Шаг ± '+quantityFormat.format(materialStep(row))+' '+row.unit:'В архиве'),
        ...(row.superseded?[]:[b('Изменить',()=>materialForm(row),'material-edit')]))));
  };
  query.oninput=refresh;
  favorites.onchange=refresh;
  group.onchange=availability.onchange=refresh;
  refresh();
  return box('section','material-catalog',head,
    panel(label('Поиск расходников',query),box('div','duo',label('Группа',group),label('Статус',availability)),
      box('div','material-filter-row',label('Только избранное',favorites),b('Шаги +/−',groupStepForm))),list);
}
async function restoreDocument(json) {
  let parsed;
  try { parsed=JSON.parse(json); } catch { throw new Error('Файл не содержит резервную копию.'); }
  const imported=restore(parsed);
  const current=await readBackupState();
  const reviewed=backup(current);
  const counts=data=>data.visits.length+' виз. · '+data.clients.length+' кл. · '+data.purchases.length+' зак.';
  show('Восстановить записи?',
    box('div','stack',dim('Копия заменит текущие записи и черновик на этом устройстве.'),
      box('dl','restore-summary',el('dt','Сейчас'),el('dd',counts(current)),el('dt','В копии'),el('dd',counts(imported))),
      actions(b('Отмена',()=>dialog.close()),b('Заменить записи',async ()=>{
        await flushDraft().catch(()=>{});
        await write(data=>{
          requireThat(backup(data)===reviewed,'Записи изменились после просмотра копии. Откройте файл снова.');
          return imported;
        },true);
        applyPreferences();
        draft=freshDraft();
        reportDate=today();
        reportMode=state.preferences.reportMode;
        dialog.close();
        render();
        notify('Записи восстановлены.');
      },'danger'))));
}
let checkingBackupReminder=false;

async function checkBackupReminder() {
  if (!state || dialog.open || checkingBackupReminder || document.visibilityState==='hidden') return;
  checkingBackupReminder=true;
  try {
    const hasRecords=Boolean(state.visits.length || state.clients.length || state.purchases.length || state.revised);
    const days=state.preferences.backupDays;
    if (await claimBackupReminder(hasRecords,days) && !dialog.open && document.visibilityState!=='hidden') {
      show('Пора создать резервную копию',
        dim('Сохраните зашифрованную копию вне телефона, чтобы вернуть записи после очистки или потери устройства.'),
        actions(b(days===3?'Через три дня':'Отложить',()=>dialog.close()),b('Создать копию',exportBackup,'primary')));
    }
  } catch(error) {
    // Если отметку не удалось сохранить, кабинет остаётся доступен.
  } finally {checkingBackupReminder=false;}
}

async function confirmBackupSaved() {
  await postponeBackupReminder(state.preferences.backupDays).catch(()=>{});
  dialog.close();
  notify('Защищённая копия сохранена.');
}

function exportBackup() {
  const field=()=>input('password','',{type:'password',minLength:8,maxLength:128,required:true,autocomplete:'off',spellcheck:false});
  const first=field(),second=field();
  const message=el('p','','danger');
  message.setAttribute('role','status');
  const entry=form(async ()=>{
    message.textContent='';
    try {
      const password=first.value;
      requireThat(password.trim() && password.length>=8,'Введите пароль от 8 символов.');
      requireThat(password===second.value,'Пароли не совпадают.');
      first.value=second.value='';
      const latest=await readBackupState();
      const archive=await native('exportBackup',{password,json:backup(latest),date:today()});
      if (!archive) return;
      if (inAPK) {await confirmBackupSaved();return;}
      show('Копия готова',dim('Сохраните зашифрованный файл вне этого устройства.'),
        b('Сохранить файл',()=>downloadArchive(archive),'primary'));
    } catch(error) {message.textContent=error.message;}
  },'Продолжить',label('Пароль копии',first),label('Повторите пароль',second),message);
  show('Защитить резервную копию',dim('Придумайте пароль от 8 символов. Сохраните его отдельно от файла.'),entry);
}
async function downloadArchive(archive) {
  if (navigator.canShare?.({files:[archive]})) {
    try {await navigator.share({files:[archive]});askWhetherBackupWasSaved();return;}
    catch(error) {if (error.name==='AbortError') return;}
  }
  const url=URL.createObjectURL(archive);
  const link=el('a');
  link.download=archive.name;
  link.href=url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
  askWhetherBackupWasSaved();
}
function askWhetherBackupWasSaved() {
  show('Копия сохранилась?',
    dim('Проверьте, что файл .kolorist появился в выбранном месте. Если он в загрузках телефона, перенесите его в облако или на компьютер.'),
    actions(b('Позже',()=>dialog.close()),b('Файл сохранён',confirmBackupSaved,'primary')));
}
async function importBackup() {
  const selection=await native('openBackup');
  if (!selection) return;
  if (!selection.protected) {await restoreDocument(selection.json);return;}
  const password=input('password','',{type:'password',required:true,maxLength:128,autocomplete:'off',spellcheck:false});
  const message=el('p','','danger');
  message.setAttribute('role','status');
  show('Открыть резервную копию',form(async ()=>{
    message.textContent='';
    try {
      const opening=native('unlockBackup',{password:password.value});
      password.value='';
      await restoreDocument(await opening);
    } catch(error) { message.textContent=error.message; }
  },'Проверить пароль',label('Пароль копии',password),message));
}
function backupsPage() {
  return box('section','',el('h1','Резервная копия'),panel(
    dim('Сохраните файл .kolorist в облако или на компьютер и храните пароль отдельно. Копию можно перенести на другой телефон.'),
    dim('В копию входят клиенты, визиты, материалы, закупки и настройки. Текущий черновик в файл не входит.'),
    b('Создать копию с паролем',exportBackup,'primary'),b('Восстановить из файла',importBackup)));
}
function applyPreferences() {
  cabinetZone=state.preferences.zone;
  document.documentElement.dataset.theme=state.preferences.theme;
  $('brand-name').textContent=state.preferences.name;
}
function settingsPage() {
  const p=state.preferences;
  const theme=choose('theme',p.theme,[['system','Как на телефоне'],['light','Светлая'],['dark','Тёмная']]);
  const timeZones=new Map([['Asia/Yakutsk','Якутск'],['Europe/Moscow','Москва'],
    ['Asia/Vladivostok','Владивосток'],['Asia/Irkutsk','Иркутск'],['Asia/Novosibirsk','Новосибирск'],
    ['Asia/Yekaterinburg','Екатеринбург'],['Europe/Kaliningrad','Калининград']]);
  const phoneZone=new Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (phoneZone && !timeZones.has(phoneZone)) timeZones.set(phoneZone,'Как на телефоне ('+phoneZone+')');
  if (!timeZones.has(p.zone)) timeZones.set(p.zone,p.zone);
  const openMaterials=input('expandMaterials','on',{type:'checkbox',checked:p.expandMaterials});
  const openRecipe=input('expandRecipe','on',{type:'checkbox',checked:p.expandRecipe});
  const openDiscount=input('expandDiscount','on',{type:'checkbox',checked:p.expandDiscount});
  const materialCost=input('showMaterialCost','on',{type:'checkbox',checked:p.showMaterialCost});
  return box('section','',el('h1','Настройки'),form(async fields=>{
    const previous=state.preferences;
    const preferences=preferencesFrom({...previous,...fields,expandMaterials:openMaterials.checked,expandRecipe:openRecipe.checked,
      expandDiscount:openDiscount.checked,showMaterialCost:materialCost.checked,
      defaultAmount:fields.amount,defaultType:fields.type,defaultTarget:fields.target});
    const idle=!hasDraft();
    await flushDraft().catch(()=>{});
    await write(data=>({...data,preferences}),idle);
    applyPreferences();
    reportDate=today();
    if (previous.reportMode!==preferences.reportMode) reportMode=preferences.reportMode;
    if (previous.backupDays!==preferences.backupDays) await postponeBackupReminder(preferences.backupDays).catch(()=>{});
    if (idle) draft=freshDraft();
    notify('Настройки сохранены.');
  },'Сохранить настройки',
  panel(el('h2','Кабинет'),label('Название кабинета',input('name',p.name,{maxLength:60,required:true})),
    label('Часовой пояс',choose('zone',p.zone,timeZones)),label('Тема',theme)),
  panel(el('h2','Шаги и расходники'),dim('Свой шаг одного материала можно задать прямо в визите или в его карточке.'),
    box('div','duo',...Object.entries(stepKeys).map(([unit,key])=>label('Шаг +/−, '+unit,input(key,p[key],{inputMode:'decimal',required:true,maxLength:12})))),
    label('По умолчанию в визите',choose('visitMaterialFilter',p.visitMaterialFilter,[['all','Все расходники'],['favorites','Избранное и введённые']])),
    label('Сортировка',choose('materialSort',p.materialSort,[['order','По заданной позиции'],['name','По алфавиту']])),
    label('Показывать закупочную цену в визите',materialCost)),
  panel(el('h2','Новый визит'),label('Стоимость работы по умолчанию, ₽',input('defaultWork',p.defaultWork,{inputMode:'decimal',maxLength:16,placeholder:'Без подстановки'})),
    el('h3','Скидка по умолчанию'),discountFields({amount:p.defaultAmount,type:p.defaultType,target:p.defaultTarget}),
    label('Раскрывать расходники',openMaterials),label('Раскрывать формулу',openRecipe),label('Раскрывать скидку',openDiscount)),
  panel(el('h2','Итоги и копии'),
    label('Период при открытии',choose('reportMode',p.reportMode,[['day','День'],['month','Месяц']])),
    label('Напоминать о копии',choose('backupDays',p.backupDays,[[3,'Раз в 3 дня'],[7,'Раз в неделю'],[14,'Раз в 2 недели'],[0,'Не напоминать']])))));
}
function tour(step=0) {
  const steps=[
    ['Запишите визит','Введите точное количество, например 8,5 г. Кнопка «Шаги +/−» задаёт прибавку для граммов, доз и штук. Нажмите на шаг рядом с материалом, чтобы задать ему своё значение.'],
    ['Сохраните формулу','В карточке клиента хранятся контакты, скидка и история окрашиваний.'],
    ['Сверьте итоги','В «Итогах» видны касса, фонд закупки и чистый заработок. Создать копию с паролем можно в разделе «Ещё».']
  ];
  const done=async()=>{await native('finishTour');dialog.close();void checkBackupReminder();};
  const [title,caption]=steps[step];
  show(title,dim(caption),actions(b('Пропустить',done),b(step+1===steps.length?'Начать': 'Далее',
    ()=>step+1===steps.length?done():tour(step+1),'primary')));
}
function morePage() {
  const links=box('div','menu-grid',
    b('Расходники и цены',()=>jump('materials')),b('Закупки',()=>jump('purchases')),
    b('Шаги +/−',groupStepForm),b('Настройки',()=>jump('settings')));
  const help=box('div','actions',b('Посмотреть обучение',()=>tour()),
    ...(!inAPK && !matchMedia('(display-mode: standalone)').matches && !navigator.standalone?
      [b('Установить на телефон',installApp)]:[]));
  return box('section','',el('h1','Ещё'),links,
    box('div','panel stack backup-callout',el('h2','Записи на этом устройстве'),
      dim('Защищённая копия пригодится при смене телефона или очистке данных браузера.'),
      b('Резервная копия',()=>jump('backup'),'primary')),help);
}
const views={visit:visitPage,clients:clientsPage,report:reportPage,more:morePage,purchases:purchasesPage,materials:materialsPage,backup:backupsPage,settings:settingsPage};
function render() {
  document.body.dataset.view=tab;
  const dock=$('visit-dock');
  dock.replaceChildren();
  dock.hidden=true;
  const back=Object.hasOwn(views,tab)&&!['visit','clients','report','more'].includes(tab);
  root.replaceChildren(...(back?[box('div','head',b('К разделу «Ещё»',()=>jump('more')))]:[]),views[tab]());
  for (const button of $('tabs').querySelectorAll('button')) {
    if (button.dataset.tab===(back?'more':tab)) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
}
$('close').onclick=()=>dialog.close();
for (const button of $('tabs').querySelectorAll('button')) button.onclick=()=>jump(button.dataset.tab);
async function openCabinet() {
  state=await read();
  applyPreferences();
  reportDate=today();
  reportMode=state.preferences.reportMode;
  draft=state.draft||freshDraft();
  const storedVisit=state.visits.find(row=>row.id===draft.id);
  if (draft.editing===true) {
    draft=storedVisit?{...draft,editing:storedVisit.created,baseRevision:storedVisit.revision??1}:freshDraft();
  } else if (draft.editing && (!storedVisit || (storedVisit.revision??1)!==(draft.baseRevision??1))) {
    draft=freshDraft();
  } else if (!draft.editing && storedVisit) draft=freshDraft();
  render();
  $('tabs').hidden=false;
  root.setAttribute('aria-busy','false');
  if (!await native('tourDone')) tour();
  else void checkBackupReminder();
}

window.addEventListener('focus',()=>void checkBackupReminder());
document.addEventListener('visibilitychange',()=>void checkBackupReminder());

function showActivation() {
  const code=input('code','',{type:'password',required:true,maxLength:28,autocapitalize:'characters',
    autocomplete:'off',spellcheck:false,placeholder:'XXXX-XXXX-XXXX'});
  const message=el('p','','danger');
  message.setAttribute('role','status');
  const unlock=form(async fields=>{
    message.textContent='';
    try {
      if (!await native('activate',{code:fields.code})) {
        message.textContent='Код не подошёл. Проверьте буквы и цифры.';
        code.focus();
        return;
      }
      code.value='';
      await openCabinet();
    } catch(error) {
      message.textContent=error.message||'Не удалось открыть кабинет.';
    }
  },'Открыть кабинет',label('Код установки',code),message);
  code.oninput=()=>{message.textContent='';};
  root.replaceChildren(box('section','activation',el('h1','Открыть кабинет'),
    dim('Введите прежний код установки. На этом устройстве его нужно ввести один раз.'),panel(unlock)));
  root.setAttribute('aria-busy','false');
}

function updateKeyboardLayout() {
  const viewport=window.visualViewport;
  const field=document.activeElement;
  const keyboard=Boolean(viewport && viewport.scale===1 && /^(INPUT|TEXTAREA)$/.test(field?.tagName)
    && window.innerHeight-viewport.height>110);
  document.body.classList.toggle('keyboard',keyboard);
  if (keyboard) document.body.style.setProperty('--keyboard-viewport',viewport.height+'px');
  else document.body.style.removeProperty('--keyboard-viewport');
}
window.visualViewport?.addEventListener('resize',updateKeyboardLayout);
document.addEventListener('focusin',updateKeyboardLayout);
document.addEventListener('focusout',()=>setTimeout(updateKeyboardLayout,0));

window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();
  installPrompt=event;
});
async function installApp() {
  if (installPrompt) {
    const prompt=installPrompt;
    installPrompt=null;
    await prompt.prompt();
    return;
  }
  show('Установить на экран телефона',
    el('p','iPhone: откройте ссылку в Safari. Нажмите «Поделиться», затем «На экран Домой». Если есть переключатель «Открывать как веб-приложение», включите его.'),
    el('p','Android: откройте ссылку в Chrome. Нажмите ⋮, затем «Установить приложение» или «Добавить на главный экран».'));
}
async function enableOffline() {
  if (inAPK) {$('offline').textContent='Готово офлайн';return;}
  if (!('serviceWorker' in navigator)) return;
  const oldController=navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if (oldController) notify('Обновление готово. Закройте и откройте кабинет после сохранения визита.');
  });
  try {
    const registration=await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});
    await navigator.serviceWorker.ready;
    $('offline').textContent='Готово офлайн';
    $('offline').dataset.ready='';
    registration.update().catch(()=>{});
    if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) navigator.storage?.persist?.().catch(()=>{});
  } catch {$('offline').textContent='Данные на устройстве';}
}
enableOffline();

(async ()=>{
  try {
    if (await native('isActivated')) await openCabinet();
    else showActivation();
  } catch {
    root.replaceChildren(panel(el('h1','Память недоступна'),dim('Закройте приложение и откройте его снова.')));
    root.setAttribute('aria-busy','false');
  }
})();
