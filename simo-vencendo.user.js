// ==UserScript==
// @name         SIMO · Vencendo
// @namespace    celesc.simo.vencendo
// @version      2.23.8
// @updateURL    https://christyanengeco-cyber.github.io/simo-vencendo/simo-vencendo.user.js
// @downloadURL  https://christyanengeco-cyber.github.io/simo-vencendo/simo-vencendo.user.js
// @description  Painel operacional dos serviços vencendo/atrasados por regional no Geomapas: regional automática, filtro de cidades, equipe responsável, corte "até a data", notificações, lotes por equipe, divisão geográfica e ordenação pela rota real das equipes.
// @match        https://geomapas.celesc.com.br/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

// ---------------------------------------------------------------------------
// FONTE LEGÍVEL deste userscript. Arquivo único, pronto para o Tampermonkey.
// Toda a lógica de negócio (regras de vencimento, WFS, lotes, rota e zonas)
// é preservada da versão anterior.
// ---------------------------------------------------------------------------

(function () {
  'use strict';

  if (window.__svVencendoLoaded) return;
  window.__svVencendoLoaded = true;

  // ============================ REGIAO ============================
  // A regional vem do seletor do proprio Geomapas (#regional): qualquer
  // regional funciona sem perfil fixo. O numero fica salvo como fallback para
  // quando o seletor ainda nao existe (ex.: harness).
  function lerRegiao() {
    const sel = document.getElementById('regional');
    let num = 0;
    let nome = '';
    if (sel && sel.value) {
      num = Number(sel.value) || 0;
      const op = sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
      nome = op ? String(op.textContent || '').trim() : '';
    }
    if (!num) {
      try { num = Number(localStorage.getItem('sv.regional')) || 0; } catch (e) { /* ignore */ }
    }
    return { num: num || CONFIG.regional, nome: nome || 'Regional ' + (num || CONFIG.regional) };
  }

  // Centro/empresa escolhido no proprio Geomapas (#centroTrabalho): "ENGECJOI"
  // mostra só os serviços da ENGECO. Vazio ("Todos os centros") não filtra.
  function lerCentro() {
    const sel = document.getElementById('centroTrabalho');
    return sel && sel.value ? String(sel.value).trim() : '';
  }

  // Centro ENGEC descoberto automaticamente (quando o seletor do Geomapas esta
  // vazio): guardado por regional para as proximas cargas irem filtradas no
  // servidor. Se o valor ficar velho, a carga vazia refaz sem filtro.
  function lerCentroAuto(num) {
    try { return localStorage.getItem('sv.centroAuto.' + num) || ''; } catch (e) { return ''; }
  }
  function salvarCentroAuto(num, centro) {
    try { localStorage.setItem('sv.centroAuto.' + num, centro); } catch (e) { /* ignore */ }
  }
  function esquecerCentroAuto(num) {
    try { localStorage.removeItem('sv.centroAuto.' + num); } catch (e) { /* ignore */ }
  }

  // Chaves de storage globais. Aceita tanto "regraData" quanto "sv.regraData".
  const ck = (chave) => {
    const s = String(chave);
    return /^sv\./.test(s) ? s : 'sv.' + s;
  };

  // ============================ CONFIG ============================
  const CONFIG = {
    regional: 3,
    servicosPorHora: ['RERLNR', 'RERLCI'],
    horaCorte: 12,
    janelaDias: 0,
    // Teto do "Até a data": a TESE (TETESE) nasce com vencimento para ~1 mês,
    // então o corte precisa alcançar essa data. Sem mudança no padrão (hoje).
    diasDataFutura: 35,
    refreshMin: 5,
    // "Religação" = RLNR (RERLNR). Ela entra na lista mesmo fora do corte de
    // data e a única forma de escondê-la é arquivar o serviço.
    religacaoPrefixo: 'RERLNR',
    // Alerta piscante da religação: dispara com <=3h do prazo ou quando o
    // vencimento cai em dia não útil; a cadência acelera do lento (3h) ao
    // rápido (40 min do prazo). O usuário ajusta os ms nas configurações das
    // notificações (engrenagem), dentro da faixa de 100 a 1500 ms.
    alertaRlnrHoras: 3,
    alertaRlnrMinRapido: 40,
    alertaRlnrMsPiso: 100,
    alertaRlnrMsTeto: 1500,
    alertaRlnrMsLento: 500,
    alertaRlnrMsRapido: 100,
    feriados: [
      '01/01/2026', '16/02/2026', '17/02/2026', '03/04/2026', '21/04/2026',
      '01/05/2026', '04/06/2026', '11/08/2026', '07/09/2026', '12/10/2026',
      '02/11/2026', '15/11/2026', '20/11/2026', '25/12/2026'
    ]
  };

  const PALETA = [
    '#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080',
    '#f032e6', '#9a6324', '#800000', '#000075', '#808000', '#e6beff',
    '#46a0f0', '#b8860b', '#2f4f4f', '#c71585', '#0050ef', '#a52a2a',
    '#2e8b57', '#ff4500'
  ];

  const CATALOGO_SERVICOS = [
    { nome: 'Verif. Nível Tensão', itens: [['NTVNIT', 'VNIT: Verificação de Nível de Tensão']] },
    { nome: 'Conexão Nova', itens: [
      ['CNCDEF', 'CDEF: Definitiva Cliente'], ['CNCDIP', 'CDIP: Definitiva Cliente - Ilum. Pública'],
      ['CNCDLJ', 'CDLJ: Definitiva Cliente - Limiar Judicial'], ['CNCDRE', 'CDRE: Definitiva Cliente - Reativação'],
      ['CNCDSB', 'CDSB: Definitiva Cliente - Subterrâneo'], ['CNCDSR', 'CDSR: Definitiva Cliente - PN/Subterrânea/Reativação'],
      ['CNCDRF', 'CDRF: Temporária Cliente - Festiva'], ['CNCTFR', 'CTFR: Temporária Cliente - Festiva/Reativação'],
      ['CNVIST', 'VIST: Vistoria - Conexão'], ['CNVPTE', 'VPTE: Vistoria Portal Técnico - Conexão']
    ] },
    { nome: 'Corte', itens: [
      ['CTCPCL', 'CPCL: Programado a Pedido Cliente'], ['CTCPCS', 'CPCS: Temporário Cliente - Prog. Subter.'],
      ['CTCTDT', 'CTDT: Temporário Empresa - Deficiência Téc.'], ['CTCTFI', 'CTFI: Temporário Empresa - Fiscalização'],
      ['CTCTFP', 'CTFP: Temporário Empresa - Falta Pagam.'], ['CTCTRA', 'CTRA: Temporário Empresa - Repasse Autorrelig.'],
      ['CTCTIL', 'CTIL: Temporário - Imped. de Acesso a Leitura'], ['CTDSCL', 'DSCL: Desl. Definitivo Cliente'],
      ['CTDSCS', 'DSCS: Desl. Definitivo Cliente - Subterrâneo'], ['CTDSEC', 'DSEC: Desl. Definitivo Encer. Contr. - Empresa'],
      ['CTDSES', 'DSES: Desl. Definitivo Encer. Contr. - Empresa Subt.'], ['CTDSRA', 'DSRA: Desl. Definitivo Repasse']
    ] },
    { nome: 'Fiscalização', itens: [
      ['FIFIDE', 'FIDE: Fiscalização - Denúncia'], ['FIEM', 'FIEM: Fiscalização a Pedido da Empresa'],
      ['FIFIPN', 'FIPN: Fiscalização a Pedido do PN'], ['FIFMUL', 'FMUL: Fiscalização - Mutirão'], ['FIFROT', 'FROT: Fiscalização de Rotina']
    ] },
    { nome: 'Modificação Instalação', itens: [
      ['MIMEPS', 'MEPS: Modif. Instalação Empresa - Proj. Sociais'], ['MIMIAC', 'MIAC: Modif. Instalação com Aumento de Carga PN'],
      ['MIMIRC', 'MIRC: Modif. Instalação com Redução de Carga PN'], ['MIMIRS', 'MIRS: Modif. Instalação Rede Subterrânea - PN'],
      ['MIMPED', 'MP&D: Modif. Instalação - Empresa/P&D'], ['MIRSAC', 'RSAC: Modif. Reforma Instalação sem Alta Carga PN'],
      ['MIVIST', 'VIST: Vistoria - Conexão'], ['MIVPTC', 'VPTC: Vistoria - Portal Técnico'],
      ['MIMIPO', 'MIMIPO: Modif. Instalação PN'], ['MIMIAL', 'MIMIAL: Modif. Instalação']
    ] },
    { nome: 'Religação', itens: [
      ['RERLCI', 'RLCI: Corte Indevido'], ['RERLDJ', 'RLDJ: Decisão Judicial'], ['RERLDT', 'RLDT: Deficiência Técnica'],
      ['RERLNR', 'RLNR: Normal'], ['RERLPG', 'RLPG: Programada'], ['RERLPS', 'RLPS: Programada Subterrâneo'],
      ['RERLUG', 'RLUG: Urgência'], ['REVIST', 'VIST: Vistoria - Conexão']
    ] },
    { nome: 'Troca de Equipamento', itens: [
      ['TETECL', 'TECL: Troca de Equip. Solicitação Cliente'], ['TETEPD', 'TEPD: Troca de Equip. Solicitação Empresa P&D'],
      ['TETESE', 'TESE: Troca de Equip. Solicitação Empresa'], ['TEVIST', 'VIST: Vistoria'], ['TEVPTE', 'VPTE: Vistoria Portal Técnico']
    ] }
  ];

  // Conjunto padrão de tipos que aparece no filtro oficial (os marcados nas
  // imagens do usuário). O resto do catálogo só entra pelo modo edição.
  const DEFAULT_SRV_FILTRO = [
    'CNCDEF', 'CNCDRE', 'CNVIST',
    'CTCTFP', 'CTCTRA', 'CTDSCL', 'CTDSCS', 'CTDSEC',
    'MIVIST', 'MIMIPO', 'MIMIAL',
    'RERLCI', 'RERLDT', 'RERLNR',
    'TETECL', 'TETESE'
  ];

  const FERIADOS = new Set(CONFIG.feriados);

  const SERVICOS_ABA_SERVICOS = new Set([
    'CNCDEF', 'CNCDRE', 'CNVIST', 'CTCTFP', 'CTCTRA', 'CTDSCL', 'CTDSEC',
    'MIVIST', 'MIMIPO', 'MIMIAL', 'RERLCI', 'RERLDT', 'RERLNR', 'RERLPS', 'RERLUG', 'TETESE'
  ]);

  // Categorias de notificação (o sino + os toasts). O usuário liga/desliga cada
  // uma no quadrinho de configuração dentro do sino.
  const NOTIF_CATS = [
    { id: 'lotes', nome: 'Lotes e despachos das equipes', desc: 'criação de lote e serviços que vão para uma equipe' },
    { id: 'sistema', nome: 'Avisos do sistema', desc: 'atualização parcial, divisão Norte/Sul' },
    { id: 'usuario', nome: 'Confirmações das minhas ações', desc: 'salvar/excluir lote, arquivar, extras' },
    { id: 'erro', nome: 'Erros e falhas', desc: 'falha ao atualizar, busca sem resultado' }
  ];
  const NOTIF_CATS_PADRAO = { lotes: true, sistema: true, usuario: true, erro: true };

  // ============================ ÍCONES (SVG) ============================
  const S = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const ICON = {
    bell: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/></svg>',
    pin: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M6 6l12 12M18 6L6 18"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>',
    lasso: '<svg viewBox="0 0 24 24" width="16" height="16" ' + S + '><path d="M3.704 14.467a10 8 0 1 1 3.115 2.375"/><path d="M7 22a5 5 0 0 1-2-3.994"/><circle cx="5" cy="16" r="2"/></svg>',
    divide: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M3 17L21 7"/><path d="M6 20l2-4M11 17l2-4M16 14l2-4"/></svg>',
    group: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M5 8l7-4 8 3-1 8-8 4-7-4z"/><path d="M5 8l7 3 8-1M12 11v8"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M3 3l18 18"/><path d="M10.6 6.2A9.6 9.6 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-2.6 3.2"/><path d="M6.3 8.3A15.6 15.6 0 0 0 3 12s4 6 9 6a9 9 0 0 0 3.6-.8"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="14" height="14" ' + S + '><path d="M12 5v14M5 12h14"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="13" height="13" ' + S + '><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>',
    undo: '<svg viewBox="0 0 24 24" width="13" height="13" ' + S + '><path d="M4 9h11a5 5 0 0 1 0 10h-4"/><path d="M4 9l4-4M4 9l4 4"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="14" height="14" ' + S + '><path d="M9 6l6 6-6 6"/></svg>',
    caret: '<svg viewBox="0 0 24 24" width="13" height="13" ' + S + '><path d="M6 9l6 6 6-6"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="14" height="14" ' + S + '><path d="M15 6l-6 6 6 6"/></svg>',
    eye: '<svg viewBox="0 0 24 24" width="14" height="14" ' + S + '><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" width="13" height="13" ' + S + '><path d="M4 20h4l10-10-4-4L4 16z"/><path d="M14 6l4 4"/></svg>',
    move: '<svg viewBox="0 0 24 24" width="13" height="13" ' + S + '><path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg>',
    name: '<svg viewBox="0 0 24 24" width="13" height="13" ' + S + '><path d="M5 6h14M12 6v13M8 19h8"/></svg>',
    layerOff: '<svg viewBox="0 0 24 24" width="15" height="15" ' + S + '><path d="M3 3l18 18"/><path d="M12 3l9 5-4.4 2.4M3 8l9 5 2.5-1.4"/><path d="M3 13l9 5 4-2.2"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="14" height="14" ' + S + '><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/></svg>'
  };

  // Cores dos grupos de separacao (alem da paleta fixa das equipes).
  const GRUPO_CORES = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

  // ============================ STATE ============================
  // Migra uma vez os dados antigos (chave global, sem regional) para a regional
  // 3 (Joinville), onde estavam os grupos/zonas antes do suporte multi-regional.
  (function migrarZonasGrupos() {
    try {
      const z = localStorage.getItem('sv.zonas');
      if (z != null && localStorage.getItem('sv.zonas.3') == null) localStorage.setItem('sv.zonas.3', z);
      const g = localStorage.getItem('sv.grupos');
      if (g != null && localStorage.getItem('sv.grupos.3') == null) localStorage.setItem('sv.grupos.3', g);
      if (z != null) localStorage.removeItem('sv.zonas');
      if (g != null) localStorage.removeItem('sv.grupos');
    } catch (e) { /* ignore */ }
  })();

  const state = {
    map: null, layer: null, source: null, overlay: null, popupEl: null, appOcorrencias: null,
    candidatos: [], servicos: [], porDoc: new Map(), todosItens: [], todosPorDoc: new Map(),
    infoVeic: new Map(), infoDoc: new Map(), infoRota: new Map(), coresEquipe: new Map(),
    equipesAnteriores: null,
    extrasDados: [],
    dataCorte: lerRegraData(), rotaNum: lerRotaNum(),
    eqSel: new Set(), srvSel: new Set(), srvNenhum: false,
    soAtrasadas: false, soHoje: false,
    zonaSel: '', zonas: [], zonaAtiva: false, zonaTemp: [], zonaLayer: null, zonaFonte: null,
    cidades: [], cidadesSel: new Set(), cidadesCache: new Map(), regiao: null, centroSel: '',
    tracoEdit: null,
    grupos: [], grupoAtivo: false, grupoTemp: [], grupoLayer: null, grupoFonte: null, grupoEditId: null,
    grupoSelId: null, grupoDraw: null, grupoFimTs: 0, dobras: lerDobras(),
    ocultarOriginais: true, ocultarDespachados: false,
    arquivados: [], extras: [], lotes: [], notificacoes: [], notifCfg: null, notifCfgAberto: false,
    presetsEq: [], presetsSrv: [], presetEdit: null, eqOcultas: new Set(), lotesOcultos: new Set(),
    scrollAbas: { equipes: 0, servicos: 0, extras: 0, arquivados: 0, detalhe: 0 },
    alertaMapaOn: true, alertaTimer: null, alertaListaTimer: null, alertaRlnr: lerAlertaRlnr(), alertaMs: 0, alertaMsQuando: 0,
    srvFiltroVisiveis: lerSrvFiltro(), srvEditMode: false,
    selecaoLote: null, editandoLote: null, loteAtivo: null, camadaLote: null, previaLote: null, camadaEquipeRota: null,
    buscaItens: [], buscaFonte: null, buscaCamada: null, buscaSeq: 0,
    lacoAtivo: false, laco: null, lacoFimTs: 0, lacoPendente: null, wbJanela: null, wbPoolAberto: false,
    wbItens: new Map(), wbBuscaTermo: '', wbBuscaItens: [], wbBuscaCarregando: false, wbBuscaSeq: 0,
    equipeAberta: null, mostrarAVencer: false, rotaCompleta: false, foraRegiao: false, docDetalhe: null, loteMergePendente: null,
    atualizadoEm: null, auditoria: null, bruto: null, avisoParcial: '', cargaVelha: null,
    aba: 'equipes', largura: 420, modo: true, carregando: false, atualizando: false,
    timer: null, ui: null, retryParcial: false
  };

  // ============================ DATAS ============================
  const pad = (n) => String(n).padStart(2, '0');

  function lerRegraData() {
    try {
      const v = localStorage.getItem(ck('regraData'));
      if (v) {
        const d = parseBR(v);
        // Uma data escolhida ontem nao pode ficar cortando tudo hoje.
        if (d && !isNaN(d.getTime())) {
          return Math.max(hoje0().getTime(), Math.min(d.getTime(), limiteDataFutura().getTime()));
        }
      }
    } catch (e) { /* ignore */ }
    return hoje0().getTime();
  }

  function salvarRegraData() {
    try { localStorage.setItem(ck('regraData'), fmtBR(new Date(state.dataCorte))); } catch (e) { /* ignore */ }
  }

  function lerRotaNum() {
    try {
      const v = localStorage.getItem(ck('rotaNumero'));
      if (v === 'real' || v === 'visivel') return v;
    } catch (e) { /* ignore */ }
    return 'real';
  }

  function salvarRotaNum() {
    try { localStorage.setItem(ck('rotaNumero'), state.rotaNum); } catch (e) { /* ignore */ }
  }

  function lerJSON(chave, padrao) {
    try {
      const raw = localStorage.getItem(ck(chave));
      if (!raw) return padrao;
      const j = JSON.parse(raw);
      return j == null ? padrao : j;
    } catch (e) { return padrao; }
  }

  function salvarJSON(chave, valor) {
    try { localStorage.setItem(ck(chave), JSON.stringify(valor)); } catch (e) { /* ignore */ }
  }

  function lerZonas(reg) {
    const r = reg != null ? reg : ((state && state.regiao && state.regiao.num) || CONFIG.regional);
    const arr = lerJSON('sv.zonas.' + r, []);
    if (!Array.isArray(arr)) return [];
    return arr.map((p) => {
      const par = Array.isArray(p) ? p : [p && p.lon, p && p.lat];
      const lon = Number(par[0]);
      const lat = Number(par[1]);
      return isFinite(lon) && isFinite(lat) ? [lon, lat] : null;
    }).filter(Boolean);
  }

  function salvarZonas() {
    try {
      const r = (state.regiao && state.regiao.num) || CONFIG.regional;
      const key = 'sv.zonas.' + r;
      if (!state.zonas || state.zonas.length < 2) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(state.zonas));
    } catch (e) { /* ignore */ }
  }

  // Grupos de separacao: [{ id, nome, cor, pontos: [[lon, lat]] }]. Cada grupo
  // é um poligono fechado; nao é por dia, persiste ate ser redesenhado/apagado.
  function lerGrupos(reg) {
    const r = reg != null ? reg : ((state && state.regiao && state.regiao.num) || CONFIG.regional);
    const arr = lerJSON('sv.grupos.' + r, []);
    if (!Array.isArray(arr)) return [];
    return arr.map((g, i) => {
      if (!g || typeof g !== 'object') return null;
      const pontos = (Array.isArray(g.pontos) ? g.pontos : []).map((p) => {
        const par = Array.isArray(p) ? p : [p && p.lon, p && p.lat];
        const lon = Number(par[0]);
        const lat = Number(par[1]);
        return isFinite(lon) && isFinite(lat) ? [lon, lat] : null;
      }).filter(Boolean);
      if (pontos.length < 3) return null;
      return {
        id: String(g.id || ('g' + i)),
        nome: String(g.nome || ('Grupo ' + (i + 1))).slice(0, 40),
        cor: /^#[0-9a-f]{6}$/i.test(g.cor || '') ? g.cor : GRUPO_CORES[i % GRUPO_CORES.length],
        pontos: pontos
      };
    }).filter(Boolean);
  }

  function salvarGrupos() {
    try {
      const r = (state.regiao && state.regiao.num) || CONFIG.regional;
      localStorage.setItem('sv.grupos.' + r, JSON.stringify(state.grupos));
    } catch (e) { /* ignore */ }
  }

  // Gavetas do painel: { chave: false } = fechada; persiste entre recargas.
  function lerDobras() {
    const v = lerJSON('sv.dobras', {});
    return v && typeof v === 'object' ? v : {};
  }

  function salvarDobras() { salvarJSON('sv.dobras', state.dobras); }

  function dobraAberta(k) { return state.dobras[k] !== false; }

  function dobraClass(k) { return 'sv-fold' + (dobraAberta(k) ? '' : ' closed'); }

  function foldBtn(k, nome, n, idN) {
    return '<button type="button" class="sv-fold-b" data-foldbtn="' + k + '" ' +
      'aria-expanded="' + dobraAberta(k) + '">' + nome +
      (n == null ? '' : '<span class="sv-tn"' + (idN ? ' id="' + idN + '"' : '') + '>' + n + '</span>') +
      '<span class="sv-caret">' + ICON.caret + '</span></button>';
  }

  function alternarDobra(k) {
    state.dobras[k] = !dobraAberta(k);
    salvarDobras();
    if (!state.ui || !state.ui.panel) return;
    const ab = dobraAberta(k);
    const box = state.ui.panel.querySelector('.sv-fold[data-fold="' + k + '"]');
    if (box) box.classList.toggle('closed', !ab);
    state.ui.panel.querySelectorAll('[data-foldbtn="' + k + '"]')
      .forEach((b) => b.setAttribute('aria-expanded', String(ab)));
  }

  function chaveDia(prefixo) { return prefixo + '.' + fmtBR(hoje0()); }

  function carregarPreferencias() {
    const arq = lerJSON('sv.arquivados', []);
    if (Array.isArray(arq)) {
      state.arquivados = arq.filter((a) => a && a.doc).map((a) => ({
        doc: String(a.doc), srv: String(a.srv || ''), rua: String(a.rua || ''),
        bairro: String(a.bairro || ''), uc: String(a.uc || ''), extra: !!a.extra,
        quando: Number(a.quando) || Date.now()
      }));
    }
    const ext = lerJSON('sv.extras', []);
    if (Array.isArray(ext)) state.extras = Array.from(new Set(ext.map(String)));
    // Snapshot do extra: garante que ele continue aparecendo mesmo que o
    // documento saia da camada do Geomapas ou a consulta falhe.
    const extD = lerJSON('sv.extrasDados', []);
    if (Array.isArray(extD)) {
      state.extrasDados = extD.filter((s) => s && s.doc && s.marcaTs).map((s) => ({
        ...s,
        marca: new Date(s.marcaTs),
        marcaOrig: new Date(s.marcaOrig || s.marcaTs),
        venc: new Date(s.marcaTs)
      }));
    }

    const lotes = lerJSON(chaveDia('sv.lotes'), []);
    if (Array.isArray(lotes)) {
      // Lote de equipe não existe mais: descarta os antigos já na carga.
      const validos = lotes.filter((l) => l && l.id && Array.isArray(l.docs));
      const dias = validos.filter((l) => l.equipe == null || l.equipe === '' || String(l.equipe) === 'sem');
      state.lotes = dias.map((l) => {
        const ignorados = Array.isArray(l.ignorados) ? Array.from(new Set(l.ignorados.map(String))) : [];
        const docs = Array.from(new Set(l.docs.map(String))).filter((d) => ignorados.indexOf(d) === -1);
        const ordem = {};
        if (l.ordem && typeof l.ordem === 'object' && !Array.isArray(l.ordem)) {
          Object.keys(l.ordem).forEach((doc) => {
            const n = Number(l.ordem[doc]);
            if (docs.indexOf(String(doc)) !== -1 && Number.isInteger(n) && n > 0) ordem[String(doc)] = n;
          });
        }
        const equipe = l.equipe == null || l.equipe === '' ? 'sem' : String(l.equipe);
        const origemDia = {};
        if (l.origemDia && typeof l.origemDia === 'object' && !Array.isArray(l.origemDia)) {
          Object.keys(l.origemDia).forEach((doc) => {
            if (docs.indexOf(String(doc)) !== -1 && l.origemDia[doc]) origemDia[String(doc)] = String(l.origemDia[doc]);
          });
        }
        return {
          id: String(l.id), nome: String(l.nome || 'Lote'), docs: docs, ordem: ordem,
          origem: String(l.origem || 'manual'), equipe: equipe, auto: !!l.auto,
          ignorados: ignorados, origemDia: origemDia
        };
      });
      if (state.lotes.length || validos.length !== dias.length) salvarLotes();
    }

    const wj = lerJSON('sv.wbJanela', null);
    if (wj && typeof wj === 'object') {
      state.wbJanela = {
        x: wj.x == null || !Number.isFinite(Number(wj.x)) ? null : Number(wj.x),
        y: wj.y == null || !Number.isFinite(Number(wj.y)) ? null : Number(wj.y),
        w: wj.w == null || !Number.isFinite(Number(wj.w)) ? null : Number(wj.w),
        h: wj.h == null || !Number.isFinite(Number(wj.h)) ? null : Number(wj.h)
      };
    }

    const w = Number(localStorage.getItem(ck('largura')));
    if (isFinite(w) && w >= 320) state.largura = Math.min(w, 960);

    const notif = lerJSON('sv.notificacoes', []);
    if (Array.isArray(notif)) {
      state.notificacoes = notif.filter((n) => n && n.texto).slice(0, 100).map((n) => ({
        id: String(n.id || ''), quando: Number(n.quando) || Date.now(),
        tipo: n.tipo === 'sistema' || n.tipo === 'erro' ? n.tipo : 'usuario',
        texto: String(n.texto), lida: !!n.lida
      }));
    }

    const cfg = lerJSON('sv.notifCfg', null);
    state.notifCfg = Object.assign({}, NOTIF_CATS_PADRAO, cfg && typeof cfg === 'object' ? cfg : {});
    NOTIF_CATS.forEach((c) => { state.notifCfg[c.id] = state.notifCfg[c.id] !== false; });

    const cores = lerJSON('sv.coresEquipe', {});
    if (cores && typeof cores === 'object' && !Array.isArray(cores)) {
      Object.keys(cores).forEach((eq) => {
        const n = Number(cores[eq]);
        if (Number.isInteger(n) && n >= 0 && n < PALETA.length) state.coresEquipe.set(String(eq), n);
      });
    }

    const pe = lerJSON('sv.presetsEquipe', []);
    if (Array.isArray(pe)) {
      state.presetsEq = pe.filter((p) => p && typeof p === 'object').slice(0, 4).map((p) => ({
        nome: String(p.nome || 'Equipe').slice(0, 30),
        equipes: Array.from(new Set((Array.isArray(p.equipes) ? p.equipes : []).map(String)))
      }));
    }
    const ps = lerJSON('sv.presetsServico', []);
    if (Array.isArray(ps)) {
      state.presetsSrv = ps.filter((p) => p && typeof p === 'object').slice(0, 8).map((p) => ({
        nome: String(p.nome || 'Serviço').slice(0, 30),
        tipos: Array.from(new Set((Array.isArray(p.tipos) ? p.tipos : []).map(String)))
      }));
    }
    const eqOc = lerJSON('sv.eqOcultas', []);
    if (Array.isArray(eqOc)) state.eqOcultas = new Set(eqOc.map(String));
    const loteOc = lerJSON('sv.lotesOcultos', []);
    if (Array.isArray(loteOc)) state.lotesOcultos = new Set(loteOc.map(String));

    state.ocultarDespachados = localStorage.getItem(ck('ocultarDespachados')) === '1';
  }

  function salvarPresets() {
    salvarJSON('sv.presetsEquipe', state.presetsEq);
    salvarJSON('sv.presetsServico', state.presetsSrv);
  }

  function salvarEqOcultas() {
    salvarJSON('sv.eqOcultas', Array.from(state.eqOcultas));
  }

  function salvarLotesOcultos() {
    // Descarta ids de lotes que nao existem mais (lotes migram/excluem por dia).
    const ids = new Set(state.lotes.map((l) => l.id));
    Array.from(state.lotesOcultos).forEach((id) => { if (!ids.has(id)) state.lotesOcultos.delete(id); });
    salvarJSON('sv.lotesOcultos', Array.from(state.lotesOcultos));
  }

  function salvarOcultarDespachados() {
    try { localStorage.setItem(ck('ocultarDespachados'), state.ocultarDespachados ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  // Configuração do pisca da religação: liga/desliga e a faixa de cadência em
  // ms (piso = piscada mais rápida perto de vencer; teto = mais lenta longe).
  function lerAlertaRlnr() {
    const v = lerJSON('sv.alertaRlnr', null) || {};
    const limitar = (ms, padrao) => {
      const n = Math.round(Number(ms));
      if (!isFinite(n) || n <= 0) return padrao;
      return Math.max(CONFIG.alertaRlnrMsPiso, Math.min(CONFIG.alertaRlnrMsTeto, n));
    };
    const rapido = limitar(v.rapido, CONFIG.alertaRlnrMsRapido);
    const lento = limitar(v.lento, CONFIG.alertaRlnrMsLento);
    return { on: v.on !== false, rapido: Math.min(rapido, lento), lento: Math.max(rapido, lento) };
  }

  function salvarAlertaRlnr() { salvarJSON('sv.alertaRlnr', state.alertaRlnr); }

  // Tipos visíveis no filtro oficial. Ausente = conjunto padrão; salvo vazio =
  // filtro sem opções (o usuário desmarcou tudo no modo edição).
  function lerSrvFiltro() {
    const v = lerJSON('sv.srvFiltro', null);
    if (Array.isArray(v)) return new Set(v.map(String));
    return new Set(DEFAULT_SRV_FILTRO);
  }
  function salvarSrvFiltro() { salvarJSON('sv.srvFiltro', Array.from(state.srvFiltroVisiveis)); }

  function salvarArquivados() { salvarJSON('sv.arquivados', state.arquivados); }

  // Arquivado cujo documento sumiu do WFS (serviço concluído) não tem mais o
  // que restaurar: sai da página de arquivados.
  function limparArquivadosAusentes() {
    const vivos = new Set((state.todosItens || []).map((s) => s.doc));
    const extras = new Set(state.extras);
    const antes = state.arquivados.length;
    state.arquivados = state.arquivados.filter((a) => vivos.has(a.doc) || extras.has(a.doc));
    if (state.arquivados.length !== antes) salvarArquivados();
  }
  function salvarExtras() { salvarJSON('sv.extras', state.extras); }
  function salvarExtrasDados() {
    const ativos = new Set(state.extras);
    salvarJSON('sv.extrasDados', state.extrasDados.filter((s) => ativos.has(s.doc)));
  }
  function salvarLotes() { salvarJSON(chaveDia('sv.lotes'), state.lotes); }
  function salvarNotificacoes() { salvarJSON('sv.notificacoes', state.notificacoes); }
  function salvarNotifCfg() { salvarJSON('sv.notifCfg', state.notifCfg || NOTIF_CATS_PADRAO); }
  function notifAtiva(cat) {
    if (!state.notifCfg) return true;
    return state.notifCfg[cat] !== false;
  }
  function salvarLargura() { try { localStorage.setItem(ck('largura'), String(state.largura)); } catch (e) { /* ignore */ } }
  function salvarCores() {
    const obj = {};
    state.coresEquipe.forEach((n, eq) => { obj[eq] = n; });
    salvarJSON('sv.coresEquipe', obj);
  }

  function rotuloRegra() { return 'até ' + fmtBR(new Date(state.dataCorte)); }

  function janelaAtual() {
    const hoje = hoje0();
    const limite = new Date(hoje.getTime());
    limite.setDate(limite.getDate() + CONFIG.janelaDias);
    return { hoje: hoje, limite: limite };
  }

  function limiteDataFutura() {
    const d = hoje0();
    d.setDate(d.getDate() + CONFIG.diasDataFutura);
    return d;
  }

  function fmtBR(d) { return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(); }
  function fmtCurto(d) { return pad(d.getDate()) + '/' + pad(d.getMonth() + 1); }
  function isoDia(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  function parseBR(s) {
    const t = String(s || '').trim();
    let m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(t);
    if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return null;
  }

  function horaDeBR(s) {
    const m = /(\d{1,2}):(\d{2})/.exec(String(s || ''));
    if (!m) return null;
    const h = Number(m[1]) + Number(m[2]) / 60;
    return isFinite(h) ? h : null;
  }

  function hoje0() {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function ehDiaNaoUtil(d) {
    if (!(d instanceof Date) || isNaN(d.getTime())) return false;
    const dow = d.getDay();
    return dow === 0 || dow === 6 || FERIADOS.has(fmtBR(d));
  }

  // Religação (RLNR) entra mesmo fora do corte de data.
  function ehReligacao(s) {
    return !!s && typeof s.srv === 'string' && s.srv.indexOf(CONFIG.religacaoPrefixo) === 0;
  }

  // Prazo real (data + hora) do serviço. Quando o SIMO não manda hora, o prazo
  // é o fim do dia do limite.
  function prazoServico(s) {
    if (!s) return 0;
    if (s.limiteTs) return s.limiteTs;
    const base = s.marcaOrig ? s.marcaOrig.getTime() : s.marcaTs;
    return (base || 0) + 24 * 3600 * 1000 - 1;
  }

  // Texto do vencimento da religação (RLNR): data + hora real do
  // DT_LIMITE_EXECUCAO. Sem hora no SIMO, so a data.
  function prazoTxt(s, completo) {
    const d = new Date(prazoServico(s));
    let t = completo ? fmtBR(d) : fmtCurto(d);
    if (s.horaLimite != null) t += (completo ? ' as ' : ' ') + pad(d.getHours()) + ':' + pad(d.getMinutes());
    return t;
  }

  // Minutos até o prazo (negativo quando já venceu).
  function minutosParaPrazo(s) {
    const alvo = prazoServico(s);
    if (!alvo) return Infinity;
    return (alvo - Date.now()) / 60000;
  }

  // Pisca em vermelho: religação a <=3h do prazo ou vencendo em dia não útil,
  // despachada ou não (não pode vencer de forma alguma).
  function alertaRlnr(s) {
    if (!s || !ehReligacao(s)) return false;
    if (s.vencTs === hoje0().getTime()) return true;
    if (ehDiaNaoUtil(s.venc) || ehDiaNaoUtil(s.marcaOrig) || ehDiaNaoUtil(hoje0())) return true;
    return minutosParaPrazo(s) <= CONFIG.alertaRlnrHoras * 60;
  }

  // Cadência do pisca: lento (500ms padrão) a 3h do prazo, encurtando até o
  // rápido (100ms padrão) a 40 min do prazo (e permanece nele quando já passou).
  // Os valores vêm da configuração do usuário, em state.alertaRlnr.
  function intervaloAlertaRlnr(s) {
    if (!alertaRlnr(s)) return 0;
    const rapido = state.alertaRlnr.rapido;
    const lento = state.alertaRlnr.lento;
    const min = minutosParaPrazo(s);
    if (min <= CONFIG.alertaRlnrMinRapido) return rapido;
    const maxMin = CONFIG.alertaRlnrHoras * 60;
    if (min >= maxMin) return lento;
    const t = (min - CONFIG.alertaRlnrMinRapido) / (maxMin - CONFIG.alertaRlnrMinRapido);
    return Math.round(rapido + t * (lento - rapido));
  }

  function haversine(a, b) {
    const R = 6371000;
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad;
    const la1 = a.lat * rad;
    const la2 = b.lat * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ============================ API ============================
  // O caminho do WFS ja mudou duas vezes. Em vez de chutar, lemos a URL da
  // camada "ocorrencias" do proprio app e, se ela nao expuser um WFS, sondamos
  // os caminhos conhecidos com resultType=hits (resposta minuscula, 4s). O
  // vencedor fica em localStorage (sv.wfsBase) e e re-sondado se uma consulta
  // real estourar.
  const WFS_PARAMS = 'service=WFS&version=1.0.0&request=GetFeature';
  const WFS_BASES = [
    // O Geomapas trocou o caminho em 16/12/2026 (/geoserver/Celesc/wfs →
    // /celesc/wfs). O atual vem primeiro; os antigos ficam de reserva.
    '/celesc/wfs',
    '/geoserver/celesc/wfs',
    '/geoserver/Celesc/wfs'
  ];
  let wfsBase = '';
  let wfsResolvendo = null;

  // Normaliza uma URL do app para o caminho do WFS (sem host nem query).
  function caminhoWfs(u) {
    if (!u || typeof u !== 'string') return '';
    let p = u.split('?')[0].split('#')[0].replace(/^[a-z]+:\/\/[^/]+/i, '');
    if (p.charAt(0) !== '/') p = '/' + p;
    return /\/wfs$/i.test(p) ? p : '';
  }

  // VectorSource expõe getUrl(); camadas WMS expõem getParams(). Só serve o
  // que termina em /wfs.
  function baseDaCamada() {
    let l = state.appOcorrencias;
    if (!l) { try { l = acharLayer('ocorrencias'); } catch (e) { /* mapa ainda nao existe */ } }
    let src = null;
    try { src = l && l.getSource ? l.getSource() : null; } catch (e) { /* ignore */ }
    if (!src) return '';
    const urls = [];
    try { if (src.getUrl) urls.push(src.getUrl()); } catch (e) { /* ignore */ }
    try {
      const p = src.getParams ? src.getParams() : null;
      if (p) urls.push(p.url, p.URL);
    } catch (e) { /* ignore */ }
    for (const u of urls) {
      const p = caminhoWfs(u);
      if (p) return p;
    }
    return '';
  }

  function lerWfsBase() {
    try {
      const v = localStorage.getItem('sv.wfsBase');
      return v && /^\/[\w./-]+$/.test(v) ? v : '';
    } catch (e) { return ''; }
  }

  function salvarWfsBase(b) {
    try { localStorage.setItem('sv.wfsBase', b); } catch (e) { /* ignore */ }
  }

  function urlWfs(base, typeName, extra) {
    return base + '?' + WFS_PARAMS + '&typeName=Celesc:' + typeName + (extra || '');
  }

  // Sonda leve: confirma que o caminho responde. Usa resultType=hits (resposta
  // minuscula) e, se o servidor responder mas recusar o hits, confirma com uma
  // unica feature em JSON. Caminho pendurado custa so o timeout curto.
  async function requisitarWfs(base, extra, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms || 4000);
    try {
      const r = await fetch('/api?geo=' + encodeURIComponent(urlWfs(base, 'ocorrencias', extra)),
        { credentials: 'same-origin', signal: ctrl.signal });
      const txt = await r.text();
      return { status: r.status, txt: txt, abortado: false };
    } catch (e) {
      return { status: 0, txt: '', abortado: !!(e && e.name === 'AbortError') };
    } finally { clearTimeout(timer); }
  }

  async function sondarWfs(base) {
    const h = await requisitarWfs(base, '&resultType=hits');
    if (h.status >= 200 && h.status < 300 && /FeatureCollection|numberOfFeatures/i.test(h.txt) && !/ExceptionReport/i.test(h.txt)) return true;
    if (h.abortado || !h.status) return false; // pendurou/sem resposta: caminho morto
    const t = await requisitarWfs(base, '&maxFeatures=1&outputFormat=application/json&srsname=EPSG:4326');
    if (t.status < 200 || t.status >= 300) return false;
    try { return !!JSON.parse(t.txt).type; } catch (e) { return false; }
  }

  async function resolverWfsBase(forcar) {
    if (forcar) wfsBase = '';
    if (wfsBase) return wfsBase;
    if (wfsResolvendo) return wfsResolvendo;
    wfsResolvendo = (async () => {
      // O caminho do WFS muda de vez em quando (16/12/2026: /geoserver/Celesc/wfs
      // → /celesc/wfs) e o valor salvo pode estar morto: sonda todos os
      // candidatos em paralelo e fica com o que responder. Caminho morto custa
      // so o timeout curto da sonda; confiar no salvo custava 30 s de consulta.
      const tentar = [];
      const add = (b) => { if (b && tentar.indexOf(b) === -1) tentar.push(b); };
      add(lerWfsBase());
      add(baseDaCamada());
      WFS_BASES.forEach(add);
      // Promise.any: fica com o primeiro que responder, sem esperar os 4 s dos
      // caminhos mortos (eles seguem em segundo plano, sem efeito).
      const candidatos = tentar.map((b) => sondarWfs(b).then((ok) => ok ? b : Promise.reject(new Error(b))));
      try {
        wfsBase = await Promise.any(candidatos);
        salvarWfsBase(wfsBase);
        return wfsBase;
      } catch (e) {
        // Nada respondeu (sessao/instabilidade): usa o primeiro e deixa a
        // consulta real decidir; nao grava um caminho nao verificado.
        wfsBase = tentar[0] || WFS_BASES[0];
        return wfsBase;
      }
    })();
    try { return await wfsResolvendo; } finally { wfsResolvendo = null; }
  }

  // Centro ENGEC das opcoes do proprio Geomapas. O seletor e preenchido com os
  // centros da consulta de ocorrencias do app (chega logo depois do load), nao
  // vem marcado; espera um pouco e usa o unico ENGEC. Sem isso a primeira
  // carga teria que baixar a regional inteira so para descobrir o centro.
  async function descobrirCentroEng() {
    const sel = document.getElementById('centroTrabalho');
    if (!sel) return '';
    const fim = Date.now() + 4000;
    do {
      const eng = new Set();
      for (const o of sel.options) {
        const v = String(o.value || '').trim();
        if (v.indexOf('ENGEC') === 0) eng.add(v);
      }
      if (eng.size === 1) return [...eng][0];
      if (eng.size > 1 || Date.now() >= fim) return '';
      await new Promise((r) => setTimeout(r, 200));
    } while (true);
  }

  // Busca no WFS via proxy /api do Geomapas. Repete a consulta quando a falha
  // e transitoria (rede, CORS, 5xx, 429 ou timeout), porque no boot da pagina
  // as chamadas concorrem com as do proprio Geomapas e costumam estourar.
  async function geo(typeName, filtro, tentativas) {
    const max = tentativas || 3;
    const montar = (b) => {
      let q = urlWfs(b, typeName, '&outputFormat=application/json&srsname=EPSG:4326');
      if (filtro) q += '&cql_filter=' + filtro;
      return q;
    };
    let base = await resolverWfsBase();
    let q = montar(base);
    let ultimo = null;
    let sondou = false;
    for (let i = 0; i < max; i++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30000);
      try {
        const r = await fetch('/api?geo=' + encodeURIComponent(q), { credentials: 'same-origin', signal: ctrl.signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const txt = await r.text();
        let j;
        try { j = JSON.parse(txt); } catch (e) { throw new Error('resposta inválida (sessão expirada?)'); }
        return j.features || [];
      } catch (e) {
        const abortado = !!(e && e.name === 'AbortError');
        ultimo = abortado ? new Error('tempo esgotado no servidor') : e;
        const status = Number((String(ultimo && ultimo.message).match(/^HTTP (\d+)/) || [])[1] || 0);
        const transitorio = abortado || (e instanceof TypeError) || status === 429 || status >= 500;
        // Caminho morto: esquece a base e sonda de novo uma unica vez (4s por
        // candidato em vez de 30s x 3). Se achou outra, ja repete a consulta.
        if (!sondou && (abortado || /^resposta inválida/.test(ultimo.message))) {
          sondou = true;
          const antes = base;
          base = await resolverWfsBase(true);
          if (base !== antes) {
            q = montar(base);
            continue;
          }
        }
        if (!transitorio || i === max - 1) throw ultimo;
        await new Promise((r) => setTimeout(r, 900 * (i + 1)));
      } finally { clearTimeout(timer); }
    }
    throw ultimo || new Error('falha ao consultar o servidor');
  }

  // ============================ DADOS ============================
  function corEquipe(eq) {
    const s = String(eq || 'sem');
    if (s === 'sem') return '#8B9AA8';
    if (state.coresEquipe.has(s)) return PALETA[state.coresEquipe.get(s)];
    const usadas = new Set(state.coresEquipe.values());
    let idx = -1;
    for (let i = 0; i < PALETA.length; i++) { if (!usadas.has(i)) { idx = i; break; } }
    if (idx === -1) {
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      idx = h % PALETA.length;
    }
    state.coresEquipe.set(s, idx);
    salvarCores();
    return PALETA[idx];
  }

  function dividirEndereco(end) {
    const t = String(end || '').replace(/\s*-\s*[A-Za-z]{2,12}\s*$/, '').trim();
    const i = t.lastIndexOf(',');
    if (i > 0) return { rua: t.slice(0, i).trim(), bairro: t.slice(i + 1).trim() };
    return { rua: t, bairro: '' };
  }

  // Municipio do servico por ponto-no-poligono (camada municipios do WFS).
  // Sem municipios carregados, devolve '' e o filtro de cidade fica desligado.
  function cidadeDoPonto(lon, lat) {
    const turf = window.turf;
    if (!turf || !turf.booleanPointInPolygon || !state.cidades.length) return '';
    const pt = turf.point([lon, lat]);
    for (const c of state.cidades) {
      try { if (turf.booleanPointInPolygon(pt, c.geom)) return c.nome; } catch (e) { /* ignore */ }
    }
    // Ponto fora de todos os poligonos (coastline simplificada, ilha, borda):
    // usa o municipio mais proximo da LOCALIZACAO, nunca o sufixo do endereco.
    const kx = Math.cos(lat * Math.PI / 180);
    let maisProxima = '';
    let menorD = Infinity;
    for (const c of state.cidades) {
      const d = distanciaRings(lon, lat, c.geom, kx);
      if (d < menorD) { menorD = d; maisProxima = c.nome; }
    }
    // Longe de tudo (extra de outra regional): melhor sem cidade do que a
    // cidade errada.
    return Math.sqrt(menorD) * 111320 <= 5000 ? maisProxima : '';
  }

  // Menor distancia (ao quadrado, em graus ajustados por kx) do ponto ate os
  // aneis do municipio. So roda quando o ponto cai fora de todos os poligonos.
  function distanciaRings(lon, lat, geom, kx) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : (geom.type === 'MultiPolygon' ? geom.coordinates : []);
    let melhor = Infinity;
    for (const poly of polys) for (const anel of poly) {
      for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
        const ax = anel[j][0], ay = anel[j][1];
        const bx = anel[i][0], by = anel[i][1];
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        let t = l2 ? ((lon - ax) * dx + (lat - ay) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = (lon - (ax + t * dx)) * kx;
        const py = lat - (ay + t * dy);
        const d = px * px + py * py;
        if (d < melhor) melhor = d;
      }
    }
    return melhor;
  }

  function cidadeDoGrupo(g) {
    if (!g || !g.pontos || !g.pontos.length) return '';
    // centróide simples: media dos pontos
    let lon = 0, lat = 0;
    for (const p of g.pontos) { lon += p[0]; lat += p[1]; }
    lon /= g.pontos.length; lat /= g.pontos.length;
    return cidadeDoPonto(lon, lat);
  }

  function grupoVisivel(g) {
    const total = (state.cidades || []).length;
    if (!total || !state.cidadesSel || state.cidadesSel.size === total) return true;
    const c = cidadeDoGrupo(g);
    if (!c) return true; // sem cidade conhecida: nao filtra
    return state.cidadesSel.has(c);
  }

  function itemDeFeature(f, opts) {
    if (!f) return null;
    const p = f.properties || {};
    const aud = opts && opts.aud;
    const recusar = (motivo) => {
      if (aud) aud[motivo] = (aud[motivo] || 0) + 1;
      return null;
    };
    // Centro escolhido no proprio Geomapas (#centroTrabalho): ENGECJOI mostra
    // so os servicos da ENGECO; vazio = todos os centros da regional.
    // O extra aceita qualquer centro (o usuario escolheu o documento).
    if (!(opts && opts.qualquerCidade) && state.centroSel &&
        String(p.NM_CENTRO_TRABALHO || '').trim() !== state.centroSel) {
      return recusar('outroCentro');
    }
    const srv = String(p.SG_SERVICO || '');
    const marcaOrig = parseBR(p.DT_LIMITE_EXECUCAO);
    if (!marcaOrig) return recusar('semData');
    let marca = marcaOrig;
    const hora = horaDeBR(p.DT_LIMITE_EXECUCAO);
    const porHora = CONFIG.servicosPorHora.indexOf(srv) !== -1;
    const contaAnterior = porHora && hora != null && hora < CONFIG.horaCorte;
    if (contaAnterior) {
      marca = new Date(marcaOrig.getTime());
      marca.setDate(marca.getDate() - 1);
    }
    // Prazo real com hora (para o alerta piscante). Sem hora no SIMO, vale o
    // fim do dia do limite.
    let limiteTs;
    if (hora != null) {
      const hh = Math.floor(hora);
      const mm = Math.round((hora - hh) * 60);
      limiteTs = new Date(marcaOrig.getFullYear(), marcaOrig.getMonth(), marcaOrig.getDate(), hh, mm).getTime();
    } else {
      limiteTs = marcaOrig.getTime() + 24 * 3600 * 1000 - 1;
    }
    if (!f.geometry || !f.geometry.coordinates) return recusar('semGeometria');

    const end = dividirEndereco(p.NM_ENDERECO);
    const doc = String(p.NR_DOCUMENTO);
    let equipe = '';
    let vid = state.infoDoc.get(doc);
    if (!vid) {
      const v = p.NR_VEICULO != null ? String(p.NR_VEICULO) : '';
      if (v && v !== '0') vid = v;
    }
    if (vid && state.infoVeic.has(vid)) equipe = state.infoVeic.get(vid).equipe;
    const rr = state.infoRota.get(doc);
    const rotaRank = rr && vid && String(rr.veic) === String(vid) ? rr.rank : null;
    // O Geomapas guarda o bloco "Obs:" dentro de DS_INFO_COMPLEMENTARES
    // ("...<Br>Obs: AP 605 tor 1 cx 56 ...<Br>"), não numa coluna própria.
    const info = String(p.DS_INFO_COMPLEMENTARES || '');
    const mObs = info.match(/Obs:\s*([\s\S]*?)(?:<Br>|$)/i);
    const chaveObs = Object.keys(p).find((k) => /OBS/i.test(k));
    const obs = (mObs ? mObs[1] : (chaveObs ? p[chaveObs] : '')).replace(/<Br>/gi, ' ').trim();

    return {
      doc: doc,
      protocolo: p.NR_PROTOCOLO_CLIENTE != null ? String(p.NR_PROTOCOLO_CLIENTE) : '',
      uc: p.NR_UNIDADE_CONSUMIDORA != null ? String(p.NR_UNIDADE_CONSUMIDORA) : '',
      srv: srv,
      estagio: p.NR_ESTAGIO,
      obs: obs,
      rua: end.rua,
      bairro: end.bairro,
      endereco: String(p.NM_ENDERECO || ''),
      marca: marca,
      marcaTs: marca.getTime(),
      marcaOrig: marcaOrig,
      limiteTs: limiteTs,
      horaLimite: hora,
      contaAnterior: contaAnterior,
      venc: marca,
      vencTs: marca.getTime(),
      equipe: equipe,
      rotaRank: rotaRank,
      lon: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
      cidade: cidadeDoPonto(f.geometry.coordinates[0], f.geometry.coordinates[1])
    };
  }

  // Municipios da regional ativa (camada municipios do WFS). Cache por numero.
  async function carregarCidades(num) {
    if (state.cidadesCache.has(num)) return state.cidadesCache.get(num);
    let cidades = [];
    try {
      const feats = await geo('municipios', 'NR_REGIONA=' + Number(num));
      const mapa = new Map();
      for (const f of feats) {
        const p = f.properties || {};
        const nome = String(p.NM_MUNICIP || '').trim();
        if (!nome || !f.geometry) continue;
        // O layer municipios fracta alguns municipios (ex.: SFS continente +
        // ilha) em mais de uma feature. Junta todas no mesmo MultiPolygon;
        // antes o dedupe por nome descartava a ilha e o ponto ficava sem cidade.
        const g = f.geometry;
        const aneis = g.type === 'Polygon' ? [g.coordinates] : (g.type === 'MultiPolygon' ? g.coordinates : []);
        if (!aneis.length) continue;
        let c = mapa.get(nome);
        if (!c) {
          c = { nome: nome, geom: { type: 'MultiPolygon', coordinates: [] } };
          mapa.set(nome, c);
        }
        c.geom.coordinates.push(...aneis);
      }
      cidades = Array.from(mapa.values()).sort((a, b) => a.nome.localeCompare(b.nome));
      // Nao guarda falha/vazio no cache: permite nova tentativa no proximo refresh.
      if (cidades.length) state.cidadesCache.set(num, cidades);
    } catch (e) { /* sem municipios: filtro de cidade desligado */ }
    return cidades;
  }

  function lerCidadesSel(num) {
    try {
      const raw = localStorage.getItem('sv.cidades.' + num);
      if (!raw) return null;
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? new Set(arr.map(String)) : null;
    } catch (e) { return null; }
  }

  function salvarCidadesSel() {
    try {
      localStorage.setItem('sv.cidades.' + ((state.regiao && state.regiao.num) || CONFIG.regional),
        JSON.stringify([...state.cidadesSel]));
    } catch (e) { /* ignore */ }
  }

  // Ultima carga boa guardada no navegador: o state.bruto em memoria morre no F5,
  // e com o WFS falhando o painel abriria vazio. Guarda so a ultima (1 regional).
  // shortcut: se os dados brutos estourarem a cota do localStorage, segue sem cache.
  function salvarUltimaCarga() {
    if (!state.bruto || !state.bruto.oc || !state.bruto.oc.length) return;
    try {
      localStorage.setItem('sv.ultimaCarga', JSON.stringify({
        quando: Date.now(),
        regional: (state.regiao && state.regiao.num) || 0,
        dados: state.bruto
      }));
    } catch (e) { /* cota cheia: segue sem cache */ }
  }

  function lerUltimaCarga(num) {
    try {
      const c = JSON.parse(localStorage.getItem('sv.ultimaCarga') || 'null');
      return c && c.dados && c.regional === num ? c : null;
    } catch (e) { return null; }
  }

  function horaCurta(ts) {
    const d = new Date(ts);
    return fmtBR(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  async function carregar() {
    state.carregando = true;
    atualizarStatus('carregando...');
    progresso(8);

    const regiao = lerRegiao();
    state.regiao = regiao;
    const centroSel = lerCentro();
    state.centroSel = centroSel || lerCentroAuto(regiao.num);
    try { localStorage.setItem('sv.regional', String(regiao.num)); } catch (e) { /* ignore */ }
    state.zonas = lerZonas(regiao.num);
    state.grupos = lerGrupos(regiao.num);

    // Sem centro no seletor e sem valor aprendido: descobre o ENGEC nas opcoes do
    // Geomapas antes das consultas grandes. O filtro no servidor corta a
    // regional inteira; sem ele a carga traz 1,4 MB para descartar quase tudo.
    if (!state.centroSel) {
      const centroEng = await descobrirCentroEng();
      if (centroEng) state.centroSel = centroEng;
    }

    // Municipios e as tres consultas do WFS em paralelo: antes os municipios
    // (16 s no primeiro uso) seguravam a fila inteira. Cada tarefa avanca a barra.
    let feitos = 0;
    const avancar = () => progresso(8 + Math.min(4, ++feitos) * 19);
    const marcar = (p) => p.then((v) => { avancar(); return v; }, (e) => { avancar(); throw e; });
    // Centro escolhido no Geomapas vai para o filtro do servidor: sem isso a
    // consulta traz a regional inteira (1,4 MB, ~20 s) e quase tudo e
    // descartado no navegador. Sem centro no seletor, usa o ENGEC aprendido.
    const centroFiltro = state.centroSel;
    const filtroOc = 'NR_REGIONAL=' + Number(regiao.num) +
      (centroFiltro ? ' AND NM_CENTRO_TRABALHO=' + cqlStr(centroFiltro) : '');
    const [cidades, respostas] = await Promise.all([
      marcar(carregarCidades(regiao.num)),
      Promise.allSettled([
        marcar(geo('ocorrencias', filtroOc)),
        marcar(geo('despachos', 'NR_REGIONAL=' + Number(regiao.num))),
        marcar(geo('veiculos'))
      ])
    ]);
    state.cidades = cidades;
    const salvas = lerCidadesSel(regiao.num);
    // Falha passageira do layer municipios (lista vazia): não zera a seleção
    // salva, senão a próxima carga boa já começa com "nenhuma" marcada.
    if (cidades.length) {
      state.cidadesSel = salvas
        ? new Set([...salvas].filter((n) => cidades.some((c) => c.nome === n)))
        : new Set(cidades.map((c) => c.nome));
      salvarCidadesSel();
    } else {
      state.cidadesSel = salvas || new Set();
    }
    // Uma consulta que falha nao derruba as outras: mantem os dados da ultima
    // carga boa daquela consulta e segue com o resto.
    const velha = state.bruto ? null : lerUltimaCarga(regiao.num);
    const antes = state.bruto || (velha ? velha.dados : {});
    const falhas = [];
    const pegar = (r, rotulo, anterior) => {
      if (r.status === 'fulfilled') return r.value;
      const motivo = (r.reason && r.reason.message) ? r.reason.message : String(r.reason);
      falhas.push(rotulo + ': ' + motivo);
      return anterior || [];
    };
    const oc = pegar(respostas[0], 'servicos', antes.oc);
    const des = pegar(respostas[1], 'despachos', antes.des);
    const veic = pegar(respostas[2], 'veiculos', antes.veic);
    if (falhas.length === 3 && !state.bruto && !velha) throw new Error(falhas[0]);
    state.bruto = { oc: oc, des: des, veic: veic };
    state.cargaVelha = (falhas.length && velha) ? velha.quando : null;
    state.avisoParcial = falhas.length ? 'Atualização parcial (' + falhas.join(' · ') + ')' : '';
    if (state.cargaVelha) {
      state.avisoParcial = 'Última carga salva de ' + horaCurta(state.cargaVelha) + '. ' + state.avisoParcial;
    }

    // Centro filtravel (escolhido ou aprendido) sem resultado: refaz sem filtro
    // para um valor velho nao deixar o painel vazio.
    if (!oc.length && !centroSel) {
      try {
        const semFiltro = await geo('ocorrencias', 'NR_REGIONAL=' + Number(regiao.num));
        if (semFiltro.length) {
          state.bruto.oc = semFiltro;
          oc.push(...semFiltro);
          state.centroSel = '';
          esquecerCentroAuto(regiao.num);
        }
      } catch (e) { /* mantem o vazio e tenta de novo na proxima carga */ }
    }

    // Se o seletor de centro do Geomapas nao estiver definido ("Todos os
    // centros"), padroniza para a empresa ENGEC da regional (ex.: ENGECJOI),
    // para nao misturar com serviços de outros prestadores.
    if (!state.centroSel) {
      const eng = new Set();
      for (const f of oc) {
        const c = String(((f && f.properties) || {}).NM_CENTRO_TRABALHO || '').trim();
        if (c.indexOf('ENGEC') === 0) eng.add(c);
      }
      if (eng.size === 1) state.centroSel = [...eng][0];
    }
    // Aprende o centro para as proximas cargas, mesmo com o seletor vazio.
    if (!centroSel && state.centroSel) salvarCentroAuto(regiao.num, state.centroSel);

    state.infoVeic = new Map();
    for (const f of veic) {
      const p = f.properties || {};
      const num = p.NR_VEICULO_EMPRESA != null && p.NR_VEICULO_EMPRESA !== ''
        ? String(p.NR_VEICULO_EMPRESA) : String(p.NR_VEICULO);
      const info = { equipe: num };
      state.infoVeic.set(String(p.NR_VEICULO), info);
    }

    state.infoDoc = new Map();
    state.infoRota = new Map();
    const rotas = new Map();
    for (const f of des) {
      const p = f.properties || {};
      const doc = String(p.NR_DOCUMENTO);
      const veic = String(p.NR_VEICULO);
      state.infoDoc.set(doc, veic);
      if (p.NR_RANK_DESPACHO == null || p.NR_RANK_DESPACHO === '') continue;
      const rank = Number(p.NR_RANK_DESPACHO);
      if (!isFinite(rank)) continue;
      if (rotas.has(doc)) rotas.set(doc, null);
      else rotas.set(doc, { veic: veic, rank: rank });
    }
    rotas.forEach((r, doc) => { if (r) state.infoRota.set(doc, r); });

    const { limite } = janelaAtual();
    const aud = {
      lidos: oc.length, outroCentro: 0, servicoExcluido: 0,
      semData: 0, semGeometria: 0, futuros: 0, candidatos: 0
    };
    const out = [];
    const todos = [];
    for (const f of oc) {
      const item = itemDeFeature(f, { aud: aud });
      if (!item) continue;
      todos.push(item);
      if (item.marcaTs > limite.getTime() && !ehReligacao(item)) { aud.futuros++; continue; }
      out.push(item);
    }
    aud.candidatos = out.length;
    state.auditoria = aud;

    state.todosItens = todos;
    state.candidatos = out;
    progresso(90);
    await carregarExtrasFaltantes();
    progresso(96);
    if (respostas[0].status === 'fulfilled') limparArquivadosAusentes();
    if (respostas[0].status === 'fulfilled') salvarUltimaCarga();
    montarServicos();
    notificarTrocasEquipe();
    const agora = state.cargaVelha ? new Date(state.cargaVelha) : new Date();
    state.atualizadoEm = pad(agora.getHours()) + ':' + pad(agora.getMinutes());
    state.carregando = false;
    return state.servicos;
  }

  // Recarrega todos os extras a cada carga: o snapshot guardado pode estar
  // velho (equipe/rota mudam no Geomapas) e o serviço ficaria sem equipe.
  async function carregarExtrasFaltantes() {
    if (!state.extras.length) {
      state.extrasDados = state.extrasDados.filter((s) => state.extras.indexOf(s.doc) !== -1);
      salvarExtrasDados();
      return state.extrasDados;
    }

    const todos = state.extras.slice();
    const vivos = new Set();
    const consultados = new Set();
    let consultou = false;
    let mudou = false;
    for (let i = 0; i < todos.length; i += 40) {
      const lote = todos.slice(i, i + 40);
      const lista = lote.map((d) => cqlStr(d)).join(',');
      try {
        const feats = await geo('ocorrencias', encodeURIComponent('NR_DOCUMENTO IN (' + lista + ')'));
        consultou = true;
        lote.forEach((d) => consultados.add(String(d)));
        feats.forEach((f) => {
          const item = itemDeFeature(f, { qualquerCidade: true });
          if (!item) return;
          const idx = state.extrasDados.findIndex((e) => e.doc === item.doc);
          if (idx === -1) state.extrasDados.push(item);
          else state.extrasDados[idx] = item;
          vivos.add(item.doc);
          mudou = true;
        });
      } catch (e) {
        /* mantém o que já estava carregado */
      }
    }
    if (mudou) salvarExtrasDados();
    // Serviço concluído no Geomapas sai do WFS: remove dos extras e do snapshot,
    // para não continuar aparecendo na equipe/lista/mapa como se pendente.
    if (consultou) {
      const antes = state.extras.length;
      state.extras = state.extras.filter((d) => !consultados.has(String(d)) || vivos.has(String(d)));
      state.extrasDados = state.extrasDados.filter((s) => state.extras.indexOf(s.doc) !== -1);
      if (state.extras.length !== antes) salvarExtras();
      salvarExtrasDados();
    }
    return state.extrasDados;
  }

  function cqlStr(v) { return "'" + String(v == null ? '' : v).replace(/'/g, "''") + "'"; }

  async function buscarNoWfs(termo) {
    const t = String(termo || '').trim().toUpperCase();
    if (!t || !/^[A-Z0-9]+$/.test(t)) return [];
    const campos = /^\d+$/.test(t)
      ? ['NR_UNIDADE_CONSUMIDORA', 'NR_DOCUMENTO', 'NR_PROTOCOLO_CLIENTE']
      : ['NR_DOCUMENTO'];
    const out = [];
    const vistos = new Set();
    for (const campo of campos) {
      let feats = [];
      try { feats = await geo('ocorrencias', encodeURIComponent(campo + '=' + cqlStr(t))); } catch (e) { continue; }
      for (const f of feats) {
        const item = itemDeFeature(f, { qualquerCidade: true });
        if (item && !vistos.has(item.doc)) { vistos.add(item.doc); out.push(item); }
      }
    }
    return out;
  }

  async function buscarExtra(termo) {
    return (await buscarNoWfs(termo))[0] || null;
  }

  async function incluirExtra(item) {
    if (!item) return;
    const novo = state.extras.indexOf(item.doc) === -1;
    if (novo) {
      state.extras.push(item.doc);
      salvarExtras();
    }
    const i = state.extrasDados.findIndex((e) => e.doc === item.doc);
    if (i === -1) state.extrasDados.push(item);
    else state.extrasDados[i] = item;
    salvarExtrasDados();
    await carregarExtrasFaltantes();
    montarServicos();
    renderTally();
    renderLista();
    desenharMapa();
    if (novo) toast('Serviço ' + item.doc + ' adicionado aos extras.', { tipo: 'sistema' });
    else flashStatus('Extra ' + item.doc + ' recarregado');
  }

  // ============================ BUSCA ============================
  // Compara rua sem acento, pontuacao ou caixa: "sao joao" acha "R São João".
  function normalizarBusca(txt) {
    return String(txt || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  }

  function buscarServicosLocal(termo) {
    const t = String(termo || '').trim();
    const alvo = t.toUpperCase();
    const nt = normalizarBusca(t);
    if (!nt) return [];
    const exatos = [];
    const ruas = [];
    const vistos = new Set();
    const add = (arr, s) => { if (!vistos.has(s.doc)) { vistos.add(s.doc); arr.push(s); } };
    state.todosItens.forEach((s) => {
      if (String(s.doc).toUpperCase() === alvo || String(s.uc).toUpperCase() === alvo ||
        String(s.protocolo || '').toUpperCase() === alvo) add(exatos, s);
      if (nt.length >= 2 && normalizarBusca(s.rua).indexOf(nt) !== -1) add(ruas, s);
    });
    ruas.sort((a, b) => a.marcaTs - b.marcaTs);
    return exatos.concat(ruas);
  }

  function itemBuscaHTML(s) {
    return '<button type="button" class="sv-busca-item" data-busca-doc="' + esc(s.doc) + '">' +
      '<b>doc ' + esc(s.doc) + ' · UC ' + esc(s.uc) + '</b>' +
      '<span>' + esc(s.rua) + (s.bairro ? ' — ' + esc(s.bairro) : '') + '</span>' +
      '<span>' + esc(s.srv) + ' · ' + fmtBR(s.marca) + '</span></button>';
  }

  function mostrarBuscaNoMapa(itens) {
    if (!state.map || !itens.length) return;
    const ol = window.ol;
    if (!state.buscaCamada) {
      state.buscaFonte = new ol.source.Vector();
      state.buscaCamada = new ol.layer.Vector({
        name: 'sv-busca', source: state.buscaFonte, zIndex: 1300, style: estilizar
      });
      state.map.addLayer(state.buscaCamada);
    }
    state.buscaFonte.clear();
    itens.forEach((s) => {
      state.buscaFonte.addFeature(featureServico(ol, s, true, false, { busca: true }));
    });
    if (itens.length === 1) { centralizar(itens[0]); return; }
    const view = state.map.getView();
    if (typeof view.fit !== 'function') { centralizar(itens[0]); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    itens.forEach((s) => {
      const c = ol.proj.fromLonLat([s.lon, s.lat]);
      minX = Math.min(minX, c[0]); minY = Math.min(minY, c[1]);
      maxX = Math.max(maxX, c[0]); maxY = Math.max(maxY, c[1]);
    });
    // Sobra a largura do painel para os marcadores nao ficarem embaixo dele.
    view.fit([minX, minY, maxX, maxY], {
      padding: [70, Math.min(state.largura + 60, 560), 70, 70], maxZoom: 17, duration: 400
    });
  }

  function abrirItemBusca(doc) {
    const s = state.buscaItens.find((x) => x.doc === doc);
    if (!s || !state.buscaFonte) return;
    const f = state.buscaFonte.getFeatures().find((x) => x.get('doc') === doc);
    if (!f) return;
    centralizar(s);
    abrirPopup(f);
  }

  async function executarBusca(termo) {
    const t = String(termo || '').trim();
    if (!t || !state.ui) return;
    limparBusca();
    const seq = state.buscaSeq;
    state.ui.buscaRes.innerHTML = '<div class="sv-busca-vazio">Buscando...</div>';
    let itens = buscarServicosLocal(t);
    if (!itens.length) {
      try { itens = await buscarNoWfs(t); } catch (e) { itens = []; }
    }
    if (seq !== state.buscaSeq || !state.ui) return;
    state.buscaItens = itens;
    if (!itens.length) {
      state.ui.buscaRes.innerHTML = '<div class="sv-busca-vazio">Nenhum serviço encontrado.</div>';
      return;
    }
    state.ui.buscaRes.innerHTML = itens.map(itemBuscaHTML).join('');
    mostrarBuscaNoMapa(itens);
    if (itens.length === 1) abrirItemBusca(itens[0].doc);
  }

  function limparBusca() {
    state.buscaSeq += 1;
    state.buscaItens = [];
    if (state.buscaFonte) state.buscaFonte.clear();
  }

  function fecharBusca() {
    const ativa = !!(state.ui && state.ui.buscaPop && !state.ui.buscaPop.hidden) || !!state.buscaItens.length;
    limparBusca();
    if (state.ui && state.ui.buscaPop) state.ui.buscaPop.hidden = true;
    if (ativa) fecharPopup();
  }

  function abrirBusca() {
    if (!state.ui) return;
    if (!state.ui.buscaPop.hidden) { fecharBusca(); return; }
    fecharPops();
    state.ui.buscaPop.hidden = false;
    state.ui.buscaInput.value = '';
    state.ui.buscaRes.innerHTML = '';
    try { state.ui.buscaInput.focus(); } catch (e) { /* ignore */ }
  }

  function montarServicos() {
    const lim = state.dataCorte;
    const base = state.todosItens;
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    const extras = new Set(state.extras);

    const lista = [];
    const vistos = new Set();
    for (const s of base) {
      if (arquivados.has(s.doc)) continue;
      if (s.marcaTs > lim && !ehReligacao(s)) continue;
      lista.push({ ...s, venc: s.marca, vencTs: s.marcaTs, extra: extras.has(s.doc) });
      vistos.add(s.doc);
    }

    for (const s of state.extrasDados) {
      if (!extras.has(s.doc) || arquivados.has(s.doc) || vistos.has(s.doc)) continue;
      lista.push({ ...s, venc: s.marca, vencTs: s.marcaTs, extra: true });
      vistos.add(s.doc);
    }

    lista.sort((a, b) => a.vencTs - b.vencTs || String(a.equipe).localeCompare(String(b.equipe)));

    state.servicos = lista;
    state.porDoc = new Map(lista.map((s) => [s.doc, s]));

    const todos = new Map();
    state.todosItens.forEach((s) => todos.set(s.doc, s));
    state.extrasDados.forEach((s) => { if (!todos.has(s.doc)) todos.set(s.doc, s); });
    state.todosPorDoc = todos;

    if (state.lotes.length) sincronizarLotes();

    return lista;
  }

  // ============================ HELPERS DE REGRA/FILTRO ============================
  function temRotaReal(s) { return !!(s && s.rotaRank != null && s.equipe); }

  // Numeracao da rota real para uma lista ja ordenada. Mantem os buracos do
  // rank real ou renumera de 1..N quando o modo visivel esta ativo.
  function numerarServicosRota(lista) {
    if (!(lista || []).some(temRotaReal)) return null;
    const numeros = new Map();
    let pos = 0;
    lista.forEach((s) => {
      if (!temRotaReal(s)) return;
      pos += 1;
      numeros.set(s.doc, state.rotaNum === 'visivel' ? pos : s.rotaRank + 1);
    });
    return numeros;
  }

  function comRegra(raw) {
    return {
      ...raw,
      venc: raw.marca,
      vencTs: raw.marcaTs,
      extra: state.extras.indexOf(raw.doc) !== -1
    };
  }

  function srvPassa(srv) {
    if (state.srvNenhum) return false;
    if (!state.srvSel.size) return true;
    return state.srvSel.has(srv);
  }

  // Ordena o lote em tres passos: (1) cada ancora cai na posicao pedida;
  // (2) cada vao livre entre ancoras e preenchido por proximidade; (3) 2-opt
  // refina cada vao. As ancoras nunca saem do lugar - so o miolo entre elas e
  // reorganizado. O preenchimento e tentado de duas formas e a rota menor vence.
  function otimizarComAncoras(docs, ordem) {
    const lista = (docs || []).filter((d) => state.porDoc.has(d));
    if (lista.length < 2) return lista;
    const n = lista.length;
    const porDoc = state.porDoc;
    const dist = (a, b) => (a && b ? haversine(a, b) : 0);
    const comprimento = (slots) => {
      let total = 0;
      for (let i = 1; i < slots.length; i += 1) {
        total += dist(porDoc.get(slots[i - 1]), porDoc.get(slots[i]));
      }
      return total;
    };

    const ancoras = lista
      .filter((d) => {
        const k = Number(ordem && ordem[d]);
        return Number.isInteger(k) && k > 0;
      })
      .sort((a, b) => Number(ordem[a]) - Number(ordem[b]));

    const posicionar = () => {
      const slots = new Array(n).fill(null);
      let cursor = 0;
      ancoras.forEach((d) => {
        let alvo = Math.max(cursor, Math.min(n, Number(ordem[d])) - 1);
        while (alvo < n && slots[alvo]) alvo += 1;
        if (alvo >= n) {
          alvo = n - 1;
          while (alvo >= 0 && slots[alvo]) alvo -= 1;
        }
        if (alvo < 0) return;
        slots[alvo] = d;
        cursor = alvo + 1;
      });
      const vaos = [];
      let ini = 0;
      for (let i = 0; i <= n; i += 1) {
        if (i === n || slots[i]) {
          if (i - 1 >= ini) vaos.push([ini, i - 1]);
          ini = i + 1;
        }
      }
      return { slots, vaos };
    };

    const preencher = (duplo) => {
      const { slots, vaos } = posicionar();
      const restantes = lista.filter((d) => slots.indexOf(d) === -1);
      vaos.forEach((vao) => {
        let lo = vao[0];
        let hi = vao[1];
        let refL = lo > 0 ? porDoc.get(slots[lo - 1]) : null;
        let refR = hi + 1 < n ? porDoc.get(slots[hi + 1]) : null;
        if (!refL && !refR) {
          const d = restantes.shift();
          if (!d) return;
          slots[lo] = d;
          refL = porDoc.get(d);
          lo += 1;
        }
        while (lo <= hi) {
          let melhor = -1;
          let melhorD = Infinity;
          let lado = 0;
          for (let k = 0; k < restantes.length; k += 1) {
            const s = porDoc.get(restantes[k]);
            if (!s) continue;
            if (duplo) {
              if (refL) {
                const d = haversine(refL, s);
                if (d < melhorD) { melhorD = d; melhor = k; lado = 1; }
              }
              if (refR) {
                const d = haversine(refR, s);
                if (d < melhorD) { melhorD = d; melhor = k; lado = 2; }
              }
            } else {
              const ref = refL || refR;
              const d = ref ? haversine(ref, s) : 0;
              if (d < melhorD) { melhorD = d; melhor = k; lado = 1; }
            }
          }
          if (melhor < 0) break;
          const pick = restantes.splice(melhor, 1)[0];
          if (lado === 1) {
            slots[lo] = pick;
            refL = porDoc.get(pick);
            lo += 1;
          } else {
            slots[hi] = pick;
            refR = porDoc.get(pick);
            hi -= 1;
          }
        }
      });
      return { slots, vaos };
    };

    const refinar = (estado) => {
      const slots = estado.slots;
      const vaos = estado.vaos;
      vaos.forEach((vao) => {
        const de = vao[0];
        const ate = vao[1];
        if (ate - de < 1) return;
        const antes = de > 0 ? porDoc.get(slots[de - 1]) : null;
        const depois = ate + 1 < n ? porDoc.get(slots[ate + 1]) : null;
        const seg = [];
        for (let i = de; i <= ate; i += 1) seg.push(porDoc.get(slots[i]));
        const borda = (k) => (k < 0 ? antes : (k >= seg.length ? depois : seg[k]));
        let voltas = 0;
        let melhorou = true;
        while (melhorou && voltas < 12) {
          melhorou = false;
          voltas += 1;
          for (let i = 0; i < seg.length - 1; i += 1) {
            for (let j = i + 1; j < seg.length; j += 1) {
              const a = borda(i - 1);
              const b = borda(i);
              const c = borda(j);
              const d = borda(j + 1);
              if (dist(a, c) + dist(b, d) < dist(a, b) + dist(c, d) - 1e-6) {
                const trecho = seg.slice(i, j + 1).reverse();
                for (let k = 0; k < trecho.length; k += 1) seg[i + k] = trecho[k];
                melhorou = true;
              }
            }
          }
        }
        for (let i = de; i <= ate; i += 1) slots[i] = seg[i - de].doc;
      });
      return slots;
    };

    const rotaDupla = refinar(preencher(true));
    const rotaFrente = refinar(preencher(false));
    return comprimento(rotaDupla) <= comprimento(rotaFrente) ? rotaDupla : rotaFrente;
  }

  // Base sem os toggles atrasados/hoje: usada nos KPIs e nas contagens de região.
  // O filtro de tipos (srvSel) vale so na aba Servicos: Equipes e mapa mostram
  // todos os tipos, inclusive os cortes da rota real da equipe. Extras entram
  // sempre, com ou sem rota real.
  function semZonaFiltro() {
    return state.servicos.filter((s) => {
      if (state.ocultarDespachados && s.equipe) return false;
      if (!passaCidade(s)) return false;
      if (state.eqSel.size && !state.eqSel.has(s.equipe || 'sem')) return false;
      return true;
    });
  }

  function passaCidade(s) {
    const filtrar = state.cidades.length > 0 && state.cidadesSel.size < state.cidades.length;
    if (!filtrar) return true;
    return !!s && !!s.cidade && state.cidadesSel.has(s.cidade);
  }

  function baseFiltrado() {
    return state.zonaSel
      ? semZonaFiltro().filter((s) => zonaDoPonto(s.lon, s.lat) === state.zonaSel)
      : semZonaFiltro();
  }

  function servicosFiltrados() {
    const hojeTs = hoje0().getTime();
    return baseFiltrado().filter((s) => {
      if (state.soAtrasadas && !(s.vencTs < hojeTs)) return false;
      if (state.soHoje && !(s.vencTs === hojeTs)) return false;
      return true;
    });
  }

  function contagens() {
    const hojeTs = hoje0().getTime();
    const base = baseFiltrado();
    let atras = 0, hoje = 0;
    base.forEach((s) => {
      if (s.vencTs < hojeTs) atras++;
      else if (s.vencTs === hojeTs) hoje++;
    });
    return { total: base.length, atras: atras, hoje: hoje };
  }

  // ============================ LOTES <-> EQUIPES ============================
  function sincronizarLotes() {
    if (!state.ui || !state.lotes.length) return false;
    if (!state.porDoc || !state.porDoc.size) return false;

    let mudou = false;

    // Lote de equipe não existe mais: o serviço despachado sai do lote do dia e
    // passa a viver normalmente na aba Equipes. Lotes de equipe antigos somem.
    state.lotes.forEach((l) => {
      const ficam = [];
      l.docs.forEach((doc) => {
        const s = state.porDoc.get(doc);
        if (s && s.equipe) {
          if (l.ordem) delete l.ordem[doc];
          mudou = true;
          return;
        }
        ficam.push(doc);
      });
      l.docs = ficam;
    });

    // Lote do dia vazio (todos despachados/removidos) sai da seção, salvo se
    // está em edição ou é o lote ativo no mapa.
    state.lotes = state.lotes.filter((l) => {
      if ((l.equipe || 'sem') !== 'sem') { mudou = true; return false; }
      if (l.docs.length) return true;
      if (state.editandoLote === l.id || state.loteAtivo === l.id) return true;
      mudou = true;
      return false;
    });

    if (mudou) salvarLotes();
    return mudou;
  }

  // Avisa quando serviços passam a ter equipe (despacho no Geomapas), dizendo
  // para qual equipe foram. O primeiro load só grava a foto, sem notificar.
  function notificarTrocasEquipe() {
    const atual = new Map();
    state.todosItens.forEach((s) => atual.set(s.doc, s.equipe || ''));
    if (!state.equipesAnteriores) { state.equipesAnteriores = atual; return; }
    const porEquipe = new Map();
    atual.forEach((eq, doc) => {
      const antes = state.equipesAnteriores.get(doc) || '';
      if (eq && eq !== antes) porEquipe.set(eq, (porEquipe.get(eq) || 0) + 1);
    });
    state.equipesAnteriores = atual;
    if (!porEquipe.size) return;
    const partes = [...porEquipe].map(([eq, n]) => n + (n === 1 ? ' serviço → ' : ' serviços → ') + eq);
    toast('Foram para equipe: ' + partes.join(' · ') + '.', { tipo: 'sistema', cat: 'lotes', ms: 8000 });
  }

  // ============================ MAPA ============================
  function patchOl() {
    const ol = window.ol;
    if (!ol || !ol.Map) return false;
    if (ol.__svPatched) return true;
    ol.__svPatched = true;

    const OrigMap = ol.Map;
    const Patched = function () {
      const m = new OrigMap(...arguments);
      registrarMapa(m);
      return m;
    };
    Patched.prototype = OrigMap.prototype;
    try { Object.setPrototypeOf(Patched, OrigMap); } catch (e) { /* ignore */ }
    ol.Map = Patched;

    const st = OrigMap.prototype.setTarget;
    if (st) {
      OrigMap.prototype.setTarget = function () {
        const r = st.apply(this, arguments);
        registrarMapa(this);
        return r;
      };
    }
    return true;
  }

  function registrarMapa(m) {
    if (!m) return;
    if (state.map) {
      // Já temos um mapa. Só troca se o novo tem a camada do Geomapas e o atual
      // não (evita grudar num mapa auxiliar criado antes do principal).
      if (temCamada(m, 'ocorrencias') && !temCamada(state.map, 'ocorrencias')) state.map = m;
      return;
    }
    state.map = m;
    let tentativas = 0;
    const t = setInterval(() => {
      tentativas++;
      const l = acharLayer('ocorrencias');
      if (l || tentativas > 60) {
        clearInterval(t);
        iniciar();
      }
    }, 250);
  }

  function temCamada(m, nome) {
    if (!m || !m.getLayers) return false;
    let achou = false;
    try {
      m.getLayers().forEach((l) => { if (!achou && l.get('name') === nome) achou = true; });
    } catch (e) { /* ignore */ }
    return achou;
  }

  function acharLayer(nome) {
    if (!state.map) return null;
    const camadas = state.map.getLayers();
    let achou = null;
    camadas.forEach((l) => { if (!achou && l.get('name') === nome) achou = l; });
    return achou;
  }

  // Fallback para quando o script é injetado depois de o Geomapas criar o mapa
  // (o patch de ol.Map não pega mais a criação). Procura uma instância viva de
  // ol.Map em variáveis globais conhecidas e, em último caso, varre o window.
  function acharMapaGlobal() {
    const ol = window.ol;
    if (!ol || !ol.Map) return null;
    const chaves = ['map', 'mapa', 'mapOl', 'olMap', '_map', 'geomap', 'geomapas'];
    for (const k of chaves) {
      try { const v = window[k]; if (v instanceof ol.Map) return v; } catch (e) { /* ignore */ }
    }
    try {
      const props = Object.getOwnPropertyNames(window);
      for (const k of props) {
        if (k === 'ol' || k.indexOf('__sv') === 0) continue;
        let v;
        try { v = window[k]; } catch (e) { continue; }
        if (v instanceof ol.Map) return v;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function injetarCssPopup() {
    if (document.getElementById('sv-popup-css')) return;
    const st = document.createElement('style');
    st.id = 'sv-popup-css';
    st.textContent =
      '#sv-popup.sv-popup{font:13px/1.45 "Segoe UI",system-ui,sans-serif;background:#fff;color:#152232;' +
      'border:1px solid #d7e0e9;border-radius:10px;box-shadow:0 12px 32px rgba(11,46,79,.18);padding:12px 13px;' +
      'min-width:250px;max-width:320px;position:relative}' +
      '#sv-popup.sv-popup::after{content:"";position:absolute;left:50%;bottom:-5px;width:10px;height:10px;' +
      'background:#fff;border-right:1px solid #d7e0e9;border-bottom:1px solid #d7e0e9;' +
      'transform:translateX(-50%) rotate(45deg)}' +
      '#sv-popup .sv-pop-ttl{font-weight:600;font-size:13px;color:#0B2E4F;display:flex;align-items:center;gap:7px;' +
      'margin-bottom:6px;padding-right:20px}' +
      '#sv-popup .sv-dot{display:inline-block;width:10px;height:10px;border-radius:50%;flex:0 0 auto}' +
      '#sv-popup .sv-pop-x{position:absolute;top:7px;right:8px;border:none;background:transparent;cursor:pointer;' +
      'color:#7A8B9C;padding:2px;line-height:0}' +
      '#sv-popup .sv-pop-x:hover{color:#B42318}' +
      '#sv-popup .sv-pop-row{padding:1.5px 0;color:#3C4C5E;font-size:12px}' +
      '#sv-popup .sv-pop-row b{color:#152232}' +
      '#sv-popup .sv-pop-row.sv-atras{color:#B42318;font-weight:600}' +
      '#sv-popup .sv-pop-acts{display:flex;gap:6px;margin-top:9px;flex-wrap:wrap}' +
      '#sv-popup .sv-pop-acts button,#sv-popup .sv-pop-acts a{border:1px solid #0B2E4F;background:#0B2E4F;color:#fff;' +
      'border-radius:7px;padding:5px 10px;font-size:11.5px;cursor:pointer;text-decoration:none;display:inline-flex;' +
      'align-items:center;gap:5px}' +
      '#sv-popup .sv-pop-acts button.ghost,#sv-popup .sv-pop-acts a.ghost{background:#fff;color:#0B2E4F;border-color:#c3d0dc}' +
      '#sv-popup .sv-pop-acts button:hover,#sv-popup .sv-pop-acts a:hover{background:#123C63;color:#fff;border-color:#123C63}';
    (document.head || document.documentElement).appendChild(st);
  }

  function criarCamada() {
    const ol = window.ol;
    injetarCssPopup();
    state.source = new ol.source.Vector();
    state.layer = new ol.layer.Vector({ name: 'sv-vencendo', source: state.source, zIndex: 1200, style: estilizar });
    state.map.addLayer(state.layer);
    state.appOcorrencias = acharLayer('ocorrencias');

    state.zonaFonte = new ol.source.Vector();
    state.zonaLayer = new ol.layer.Vector({
      name: 'sv-zona', source: state.zonaFonte, zIndex: 1190,
      style: (f) => {
        if (f.get('svZonaHandle')) {
          if (!ol.style.Circle) return new ol.style.Style({});
          const ativo = f.get('svZonaHandleAtivo');
          return new ol.style.Style({
            image: new ol.style.Circle({
              radius: ativo ? 6 : 4,
              fill: new ol.style.Fill({ color: ativo ? '#5B6C7D' : '#fff' }),
              stroke: new ol.style.Stroke({ color: '#5B6C7D', width: 2 })
            })
          });
        }
        return new ol.style.Style({
          stroke: new ol.style.Stroke({ color: f.get('svTmp') ? '#B45309' : '#5B6C7D', width: f.get('svTmp') ? 2.5 : 2, lineDash: [8, 6] })
        });
      }
    });
    state.map.addLayer(state.zonaLayer);
    desenharZona();

    state.grupoFonte = new ol.source.Vector();
    state.grupoLayer = new ol.layer.Vector({
      name: 'sv-grupos', source: state.grupoFonte, zIndex: 1150, style: estilizarGrupo,
      visible: state.modo
    });
    state.map.addLayer(state.grupoLayer);
    desenharGrupos();

    state.popupEl = document.createElement('div');
    state.popupEl.id = 'sv-popup';
    state.popupEl.className = 'sv-popup';
    state.popupEl.style.display = 'none';
    document.body.appendChild(state.popupEl);

    state.overlay = new ol.Overlay({
      element: state.popupEl, positioning: 'bottom-center', offset: [0, -14], stopEvent: true
    });
    state.map.addOverlay(state.overlay);

    state.map.on('click', (ev) => {
      if (state.lacoAtivo) return;
      if (Date.now() - (state.lacoFimTs || 0) < 400) return;
      if (Date.now() - (state.grupoFimTs || 0) < 400) return;
      if (state.zonaAtiva || state.tracoEdit) { if (state.zonaAtiva) clicarZona(ev); return; }
      if (state.grupoSelId) { state.grupoSelId = null; desenharGrupos(); renderGrupos(); }
      let alvo = null;
      state.map.forEachFeatureAtPixel(ev.pixel, (f) => {
        if (f.get('svTipo') === 'vencendo') { alvo = f; return true; }
        return false;
      }, { layerFilter: (l) => l === state.layer || l === state.buscaCamada, hitTolerance: 6 });
      if (alvo) abrirPopup(alvo);
      else fecharPopup();
    });

    state.map.on('dblclick', () => {
      if (state.lacoAtivo) return;
      if (state.zonaAtiva) { finalizarZona(); }
    });
  }

  // Cache de estilos: o OpenLayers chama estilizar a cada render (pan, zoom e o
  // pisca do alerta). Recriar Style/Fill/Stroke por feature travava em PC fraco.
  const ESTILO_CACHE = new Map();
  let hojeTsCache = 0, hojeTsQuando = 0;
  function hojeTsRapido() {
    const agora = Date.now();
    // reavalia a cada minuto; a virada do dia pode atrasar até 60s (irrelevante)
    if (!hojeTsQuando || agora - hojeTsQuando > 60000) {
      hojeTsQuando = agora;
      hojeTsCache = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
    }
    return hojeTsCache;
  }

  function estilizar(f) {
    const ol = window.ol;
    const p = f.getProperties();
    const hoje = hojeTsRapido();
    const atrasado = p.vencTs < hoje;
    const extra = !!p.extra;
    const futuro = !!p.futuro || !!p.foraCorte;
    const noLote = !!(state.selecaoLote && state.selecaoLote.docs.indexOf(p.doc) !== -1);

    let raio = 7;
    let corAnel = '#ffffff';
    let largura = 1.5;
    if (futuro) { raio = 8; corAnel = '#0F7B5F'; largura = 2.4; }
    else if (atrasado) { raio = 9; corAnel = '#B42318'; largura = 2.4; }
    else if (extra) { raio = 8; corAnel = '#1D6FA5'; largura = 2; }

    const zoom = state.map && state.map.getView().getZoom ? (state.map.getView().getZoom() || 12) : 12;
    const eq = p.equipe ? String(p.equipe) : 'sem';
    const cor = corEquipe(p.equipe);
    const rota = (p.rotaRank != null && eq !== 'sem' &&
      (state.eqSel.has(eq) || state.equipeAberta === eq))
      ? (p.rotaRank === 0 ? 'A' : String(p.rotaRank)) : '';
    const chave = (futuro ? 'f' : '') + (atrasado ? 'a' : '') + (extra ? 'e' : '') +
      (p.alerta ? '!' : '') + (state.alertaMapaOn ? '1' : '0') +
      (state.alertaRlnr.on ? '1' : '0') + (noLote ? 'l' : '') + (zoom >= 14 ? 'z' : '') +
      '|' + cor + '|' + eq + '|' + rota;
    const pronto = ESTILO_CACHE.get(chave);
    if (pronto) return pronto;
    const estilos = [];
    if (p.alerta) {
      // Com o pisca desligado o anel continua (vermelho, sem alternar).
      const estatico = !state.alertaRlnr.on;
      const forte = state.alertaMapaOn;
      estilos.push(new ol.style.Style({
        image: new ol.style.Circle({
          radius: estatico ? 15 : (forte ? 16 : 14),
          fill: new ol.style.Fill({
            color: estatico ? 'rgba(217,45,32,.10)' : (forte ? 'rgba(217,45,32,.20)' : 'rgba(217,45,32,.06)')
          }),
          stroke: new ol.style.Stroke({
            color: estatico || forte ? '#D92D20' : 'rgba(217,45,32,.45)',
            width: estatico ? 2.4 : (forte ? 3.6 : 1.6)
          })
        })
      }));
    }
    if (futuro) {
      estilos.push(new ol.style.Style({
        image: new ol.style.Circle({
          radius: 15,
          fill: new ol.style.Fill({ color: 'rgba(15,123,95,.10)' }),
          stroke: new ol.style.Stroke({ color: '#0F7B5F', width: 1.5, lineDash: [4, 3] })
        })
      }));
    }
    if (noLote) {
      estilos.push(new ol.style.Style({
        image: new ol.style.Circle({
          radius: 16,
          fill: new ol.style.Fill({ color: 'rgba(227,160,8,.14)' }),
          stroke: new ol.style.Stroke({ color: '#B45309', width: 1.8, lineDash: [5, 4] })
        })
      }));
    }
    estilos.push(new ol.style.Style({
      image: new ol.style.Circle({
        radius: raio,
        fill: new ol.style.Fill({ color: cor }),
        stroke: new ol.style.Stroke({ color: corAnel, width: largura })
      })
    }));
    if (zoom >= 14) {
      estilos.push(new ol.style.Style({
        text: new ol.style.Text({
          text: p.equipe ? String(p.equipe) : '',
          font: '600 11px "Segoe UI",system-ui,sans-serif',
          offsetY: -15, overflow: true,
          fill: new ol.style.Fill({ color: '#152232' }),
          stroke: new ol.style.Stroke({ color: '#ffffff', width: 3 })
        })
      }));
    }
    if (rota) {
      estilos.push(new ol.style.Style({
        text: new ol.style.Text({
          text: rota === 'A' ? 'Atual' : rota,
          font: '700 11px "Segoe UI",system-ui,sans-serif',
          offsetY: 20, overflow: true,
          fill: new ol.style.Fill({ color: cor }),
          stroke: new ol.style.Stroke({ color: '#ffffff', width: 3 })
        })
      }));
    }
    if (ESTILO_CACHE.size > 3000) ESTILO_CACHE.clear();
    ESTILO_CACHE.set(chave, estilos);
    return estilos;
  }

  function featureServico(ol, s, futuro, foraCorte, props) {
    return new ol.Feature(Object.assign({
      geometry: new ol.geom.Point(ol.proj.fromLonLat([s.lon, s.lat])),
      svTipo: 'vencendo', doc: s.doc, uc: s.uc, srv: s.srv, equipe: s.equipe,
      rua: s.rua, bairro: s.bairro, endereco: s.endereco, extra: !!s.extra,
      rotaRank: s.rotaRank, vencTs: s.vencTs, futuro: !!futuro, foraCorte: !!foraCorte,
      alerta: alertaRlnr(s) ? 1 : 0
    }, props || {}));
  }

  // Documentos pertencentes a lotes ocultos no mapa (olho no cartao do lote).
  function docsLoteOculto() {
    const out = new Set();
    if (!state.lotesOcultos.size) return out;
    state.lotes.forEach((l) => {
      if (state.lotesOcultos.has(l.id)) l.docs.forEach((d) => out.add(d));
    });
    return out;
  }

  // Filtros da camada do mapa, compartilhados por mapa, grupo e laco: equipes
  // ocultas, lotes ocultos e o filtro de tipos (extras sempre passam). Sem isso
  // a selecao do laco/grupo diverge dos marcadores visiveis.
  function passaNaCamada(s, ocultosLote) {
    if (state.eqOcultas.has(s.equipe || 'sem')) return false;
    if (ocultosLote.has(s.doc)) return false;
    if (!s.extra && !srvPassa(s.srv)) return false;
    return true;
  }

  function desenharMapa() {
    if (!state.source || !window.ol) return;
    const ol = window.ol;
    state.source.clear();
    const feats = [];
    const vistos = new Set();
    const eqDetalhe = state.aba === 'equipes' && state.equipeAberta ? state.equipeAberta : null;
    const ocultosLote = docsLoteOculto();

    servicosFiltrados().forEach((s) => {
      if (!passaNaCamada(s, ocultosLote)) return;
      if (eqDetalhe && (s.equipe || 'sem') !== eqDetalhe) return;
      if (!Number.isFinite(s.lon) || !Number.isFinite(s.lat)) return;
      vistos.add(s.doc);
      feats.push(featureServico(ol, s, false));
    });

    if (eqDetalhe && state.mostrarAVencer) {
      const eq = eqDetalhe;
      if (eq !== 'sem') {
        const hojeTs = hoje0().getTime();
        const arquivados = new Set(state.arquivados.map((a) => a.doc));
        state.todosPorDoc.forEach((raw, doc) => {
          if (vistos.has(doc) || arquivados.has(doc)) return;
          if (state.eqOcultas.has(raw.equipe || 'sem')) return;
          if (ocultosLote.has(doc)) return;
          if (!srvPassa(raw.srv) && state.extras.indexOf(doc) === -1) return;
          if (state.ocultarDespachados && raw.equipe) return;
          if ((raw.equipe || 'sem') !== eq) return;
          if (state.zonaSel && zonaDoPonto(raw.lon, raw.lat) !== state.zonaSel) return;
          const s = comRegra(raw);
          if (s.vencTs <= hojeTs) return;
          if (!Number.isFinite(s.lon) || !Number.isFinite(s.lat)) return;
          vistos.add(doc);
          feats.push(featureServico(ol, s, true));
        });
      }
    }
    if (eqDetalhe && state.rotaCompleta && !state.eqOcultas.has(eqDetalhe)) {
      servicosForaCorte(eqDetalhe, vistos).forEach((s) => {
        feats.push(featureServico(ol, s, false, true));
      });
    }
    // "Fora da regiao": desenha os servicos da equipe aberta que a divisao
    // Sul/Norte esconderia, em qualquer data/tipo da rota.
    if (eqDetalhe && state.foraRegiao && state.zonaSel && eqDetalhe !== 'sem' &&
      !state.eqOcultas.has(eqDetalhe)) {
      const hojeTs = hoje0().getTime();
      const arquivados = new Set(state.arquivados.map((a) => a.doc));
      state.todosPorDoc.forEach((raw, doc) => {
        if (vistos.has(doc) || arquivados.has(doc)) return;
        if ((raw.equipe || 'sem') !== eqDetalhe) return;
        if (state.ocultarDespachados && raw.equipe) return;
        if (ocultosLote.has(doc)) return;
        if (!srvPassa(raw.srv) && state.extras.indexOf(doc) === -1) return;
        if (zonaDoPonto(raw.lon, raw.lat) === state.zonaSel) return;
        const s = comRegra(raw);
        if (!Number.isFinite(s.lon) || !Number.isFinite(s.lat)) return;
        vistos.add(doc);
        feats.push(featureServico(ol, s, s.vencTs > hojeTs, false, { foraRegiao: true }));
      });
    }
    state.source.addFeatures(feats);
    atualizarRotaEquipe();
  }

  function aplicarModo() {
    if (state.layer) state.layer.setVisible(state.modo);
    if (state.zonaLayer && state.zonaLayer.setVisible) state.zonaLayer.setVisible(state.modo);
    if (state.grupoLayer && state.grupoLayer.setVisible) state.grupoLayer.setVisible(state.modo);
    if (state.camadaLote && state.camadaLote.camada && state.camadaLote.camada.setVisible) {
      state.camadaLote.camada.setVisible(state.modo);
    }
    if (state.camadaEquipeRota && state.camadaEquipeRota.camada && state.camadaEquipeRota.camada.setVisible) {
      state.camadaEquipeRota.camada.setVisible(state.modo);
    }
    if (!state.appOcorrencias) state.appOcorrencias = acharLayer('ocorrencias');
    if (state.appOcorrencias) {
      state.appOcorrencias.setVisible(!(state.modo && state.ocultarOriginais));
    }
  }

  function centralizar(s) {
    if (!state.map) return;
    state.map.getView().animate({
      center: window.ol.proj.fromLonLat([s.lon, s.lat]),
      zoom: Math.max(state.map.getView().getZoom() || 12, 16),
      duration: 400
    });
  }

  // ============================ POPUP ============================
  function abrirPopup(feature) {
    const doc = feature.get('doc');
    const busca = !!feature.get('busca');
    const futuro = !!feature.get('futuro') || !!feature.get('foraCorte');
    let s = state.porDoc.get(doc);
    if (!s && busca) s = state.buscaItens.find((x) => x.doc === doc) || null;
    if (!s && futuro) {
      const raw = state.todosPorDoc.get(doc);
      if (raw) s = comRegra(raw);
    }
    if (!s || !state.overlay) return;

    const el = state.popupEl;
    const atrasado = s.vencTs < hoje0().getTime();
    let dataTxt;
    if (ehReligacao(s)) {
      dataTxt = 'Limite ' + prazoTxt(s, true);
    } else if (s.contaAnterior) {
      dataTxt = 'Limite ' + fmtBR(s.marcaOrig) + ' antes das ' + CONFIG.horaCorte + 'h · conta em ' + fmtBR(s.marca);
    } else {
      dataTxt = 'Limite ' + fmtBR(s.marca);
    }
    dataTxt += atrasado ? ' (atrasado)' : (s.vencTs === hoje0().getTime() ? ' (vence hoje)' : ' (vence ' + fmtBR(s.venc) + ')');
    const zona = zonaDoPonto(s.lon, s.lat);
    const podeExtra = busca && s.marcaTs > state.dataCorte && !ehReligacao(s) &&
      state.extras.indexOf(s.doc) === -1;
    const arquivado = state.arquivados.some((a) => a.doc === s.doc);

    el.innerHTML =
      '<div class="sv-pop-ttl">' +
      '<span class="sv-dot" style="background:' + corEquipe(s.equipe) + '"></span>' +
      (s.equipe ? 'Equipe ' + esc(s.equipe) : 'Sem equipe') +
      '<button class="sv-pop-x" data-act="fechar" title="Fechar">' + ICON.close + '</button></div>' +
      '<div class="sv-pop-row"><b>' + esc(s.srv) + '</b> · doc ' + esc(s.doc) + '</div>' +
      '<div class="sv-pop-row">' + esc(s.rua) + (s.bairro ? ' — ' + esc(s.bairro) : '') + '</div>' +
      '<div class="sv-pop-row">UC ' + esc(s.uc) + (s.protocolo ? ' · nota ' + esc(s.protocolo) : '') + '</div>' +
      (zona ? '<div class="sv-pop-row">Zona ' + rotuloZona(zona) + '</div>' : '') +
      '<div class="sv-pop-row ' + (atrasado ? 'sv-atras' : '') + '">' + dataTxt + '</div>' +
      '<div class="sv-pop-acts">' +
      (podeExtra ? '<button data-act="extra">Adicionar aos extras</button>' : '') +
      '<button class="ghost" data-act="centrar">Centralizar</button>' +
      '<button class="ghost" data-act="detalhe">Detalhes</button>' +
      (!arquivado ? '<button class="ghost" data-act="arquivar">' + ICON.trash + ' Arquivar</button>' : '') +
      '<a class="ghost" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + s.lat + ',' + s.lon + '">Maps</a>' +
      '</div>';

    el.querySelector('[data-act="fechar"]').onclick = fecharPopup;
    el.querySelector('[data-act="centrar"]').onclick = () => centralizar(s);
    el.querySelector('[data-act="detalhe"]').onclick = () => { fecharPopup(); abrirDetalhe(s.doc); };
    const extraBtn = el.querySelector('[data-act="extra"]');
    if (extraBtn) extraBtn.onclick = async () => { await incluirExtra(s); fecharPopup(); };
    const arqBtn = el.querySelector('[data-act="arquivar"]');
    if (arqBtn) arqBtn.onclick = () => { arquivarServico(s.doc); fecharPopup(); };
    el.style.display = 'block';
    state.overlay.setPosition(window.ol.proj.fromLonLat([s.lon, s.lat]));
  }

  function fecharPopup() {
    if (!state.popupEl) return;
    state.popupEl.style.display = 'none';
    if (state.overlay) state.overlay.setPosition(undefined);
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const CSS = '' +
    ':host{' +
    '--nav:#0B2E4F;--nav-2:#123C63;--nav-ink:#EAF1F8;' +
    '--bg:#FFFFFF;--soft:#F5F7FA;--soft-2:#EDF2F7;' +
    '--line:#E3E9F0;--line-2:#CBD6E1;' +
    '--ink:#152232;--ink-2:#3C4C5E;--mut:#6B7C8E;' +
    '--late:#B42318;--late-soft:#FCEDEC;--today:#B45309;--today-soft:#FDF3E4;' +
    '--ok:#0F7B5F;--ok-soft:#E9F5F1;--acc:#1D6FA5;--acc-soft:#EAF2F9;' +
    '--norte:#2F6DB2;--norte-soft:#EAF1FA;--sul:#8A5A2B;--sul-soft:#F6EFE7;' +
    '--r:8px;' +
    '--sans:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue",sans-serif;' +
    '--din:"Segoe UI Variable Display","Segoe UI",Bahnschrift,system-ui,sans-serif;' +
    'font:13px/1.5 var(--sans);color:var(--ink);-webkit-font-smoothing:antialiased}' +
    '*{box-sizing:border-box}' +
    '[hidden]{display:none!important}' +
    'button,input,select{font:inherit;color:inherit}' +
    'svg{display:block;flex:0 0 auto}' +
    ':focus-visible{outline:2px solid var(--acc);outline-offset:2px}' +

    '.sv-panel{pointer-events:auto;position:absolute;top:0;right:0;bottom:0;width:420px;min-width:340px;' +
    'max-width:92vw;background:var(--bg);display:block;overflow-y:auto;overflow-x:hidden;' +
    'border-left:1px solid var(--line-2);box-shadow:-12px 0 34px rgba(11,46,79,.10);' +
    'scrollbar-width:thin}' +
    '.sv-panel::-webkit-scrollbar{width:9px}' +
    '.sv-panel::-webkit-scrollbar-thumb{background:#C7D2DC;border-radius:6px;border:2px solid var(--bg)}' +
    '.sv-resize{position:fixed;left:auto;right:415px;top:0;bottom:0;width:10px;cursor:col-resize;' +
    'z-index:2147483010;background:transparent;pointer-events:auto;touch-action:none}' +
    '.sv-resize::after{content:"";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);' +
    'width:3px;height:52px;border-radius:3px;background:rgba(11,46,79,.35);opacity:0;transition:opacity .15s ease}' +
    '.sv-resize:hover::after,.sv-resize:active::after{opacity:1}' +
    '.sv-resize:hover,.sv-resize:active{background:rgba(29,111,165,.16)}' +

    '.sv-hdr{position:sticky;top:0;z-index:24;display:flex;align-items:center;gap:10px;padding:13px 14px;' +
    'background:var(--nav);color:#fff}' +
    '.sv-prog{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.14);overflow:hidden}' +
    '.sv-prog i{display:block;height:100%;width:0;background:#7CC4F2;transition:width .25s ease;' +
    'animation:sv-prog-pulse 1.4s ease-in-out infinite}' +
    '@keyframes sv-prog-pulse{50%{opacity:.55}}' +
    '.sv-hdr-main{flex:1;min-width:0}' +
    '.sv-eyebrow{font-size:9.5px;font-weight:600;letter-spacing:.16em;text-transform:uppercase;opacity:.7;' +
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.sv-ttl{font-family:var(--din);font-size:17px;font-weight:600;letter-spacing:.005em;line-height:1.25;' +
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.sv-cid-btn{position:relative}' +
    '.sv-cid-n{position:absolute;top:-6px;right:-6px;min-width:15px;height:15px;padding:0 3px;border-radius:8px;' +
    'background:var(--acc);color:#fff;font:700 9px/15px var(--sans);text-align:center;box-shadow:0 0 0 2px var(--nav)}' +
    '.sv-cid-list{padding:6px 0;overflow:auto;overscroll-behavior:contain;max-height:min(320px,50vh)}' +
    '.sv-cid-item{display:flex;align-items:center;gap:8px;padding:6px 12px;font-size:12px;cursor:pointer}' +
    '.sv-cid-item:hover{background:var(--soft)}' +
    '.sv-cid-item input{accent-color:var(--acc);margin:0}' +
    '.sv-cid-acoes{display:flex;gap:6px;padding:8px 10px;border-top:1px solid var(--line);background:var(--soft)}' +
    '.sv-cid-acoes button{flex:1}' +
    '.sv-stamp{font-size:10px;line-height:1.35;text-align:right;opacity:.82;font-variant-numeric:tabular-nums;' +
    'white-space:nowrap;flex:0 0 auto}' +
    '.sv-stamp b{display:block;font-family:var(--din);font-size:12.5px;font-weight:600;letter-spacing:.02em}' +
    '.sv-stamp-lbl{display:block}' +
    '.sv-panel.compact .sv-stamp-lbl{display:none}' +
    '.sv-hbtn{background:transparent;border:1px solid rgba(255,255,255,.28);color:#fff;border-radius:7px;' +
    'cursor:pointer;line-height:0;padding:7px;transition:background .15s ease,border-color .15s ease}' +
    '.sv-hbtn:hover{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.55)}' +
    '.sv-notif-n{position:absolute;top:-6px;right:-6px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;' +
    'background:var(--late);color:#fff;font:700 9.5px/16px var(--sans);text-align:center;box-shadow:0 0 0 2px var(--nav)}' +
    '.sv-notif-pop{pointer-events:auto;position:absolute;bottom:72px;right:12px;width:min(340px,calc(100vw - 40px));' +
    'max-height:min(440px,60vh);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--line-2);' +
    'border-radius:10px;box-shadow:0 18px 44px rgba(11,46,79,.22);z-index:40;color:var(--ink);text-align:left;overflow:hidden}' +
    '.sv-notif-hdr{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);' +
    'background:var(--soft)}' +
    '.sv-notif-hdr b{flex:1;font-size:12.5px;color:var(--nav)}' +
    '.sv-btn-ghost{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line-2);background:var(--bg);' +
    'border-radius:6px;font:inherit;font-size:10.5px;padding:3px 8px;cursor:pointer;color:var(--ink-2)}' +
    '.sv-btn-ghost:hover{background:var(--soft-2);border-color:var(--acc);color:var(--acc)}' +
    '.sv-notif-list{overflow:auto;overscroll-behavior:contain;flex:1;min-height:0}' +
    '.sv-notif-item{display:flex;gap:9px;padding:9px 12px;border-bottom:1px solid var(--line);font-size:11.5px;' +
    'line-height:1.4;background:var(--bg)}' +
    '.sv-notif-item:last-child{border-bottom:none}' +
    '.sv-notif-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;margin-top:5px;background:#B4C2CE}' +
    '.sv-notif-item.sistema{background:#FFFBF2}.sv-notif-item.sistema .sv-notif-dot{background:var(--today)}' +
    '.sv-notif-item.sistema .sv-notif-txt{font-weight:600}' +
    '.sv-notif-item.erro{background:var(--late-soft)}.sv-notif-item.erro .sv-notif-dot{background:var(--late)}' +
    '.sv-notif-item.erro .sv-notif-txt{font-weight:600;color:#7A1A12}' +
    '.sv-notif-item.usuario{color:var(--mut)}.sv-notif-item.usuario .sv-notif-txt{font-size:11px}' +
    '.sv-notif-txt{flex:1;min-width:0;overflow-wrap:anywhere}' +
    '.sv-notif-when{margin-top:2px;font-size:9.5px;color:var(--mut);font-variant-numeric:tabular-nums}' +
    '.sv-notif-vazio{padding:18px 12px;text-align:center;color:var(--mut);font-size:11.5px}' +
    '.sv-notif-cfg{padding:10px 12px;background:var(--soft);border-bottom:1px solid var(--line)}' +
    '.sv-notif-cfg-h{font-size:10.5px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--mut);margin-bottom:7px}' +
    '.sv-notif-cfg-row{display:flex;align-items:flex-start;gap:8px;padding:5px 0;cursor:pointer}' +
    '.sv-notif-cfg-row input{margin:1px 0 0;accent-color:var(--acc);flex:0 0 auto}' +
    '.sv-notif-cfg-txt{display:flex;flex-direction:column;min-width:0}' +
    '.sv-notif-cfg-txt b{font-size:11.5px;color:var(--ink);font-weight:600}' +
    '.sv-notif-cfg-txt em{font-style:normal;font-size:10px;color:var(--mut)}' +
    '.sv-notif-cfg-sep{height:1px;background:var(--line);margin:9px 0}' +
    '.sv-alerta-row{display:flex;align-items:center;gap:8px}' +
    '.sv-alerta-row .sv-alerta-nome{flex:1;min-width:0;font-size:11.5px;font-weight:600;color:var(--ink)}' +
    '.sv-alerta-vals{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:10px;color:var(--mut)}' +
    '.sv-alerta-vals b{font-weight:600;color:var(--ink-2);font-variant-numeric:tabular-nums}' +
    '.sv-dual{position:relative;height:26px;margin-top:2px}' +
    '.sv-dual-tr{position:absolute;left:0;right:0;top:11px;height:5px;border-radius:3px;background:var(--line-2)}' +
    '.sv-dual-fill{position:absolute;top:11px;height:5px;border-radius:3px;background:#D92D20}' +
    '.sv-dual input{position:absolute;left:0;top:0;width:100%;height:26px;margin:0;background:transparent;' +
    '-webkit-appearance:none;appearance:none;pointer-events:none}' +
    '.sv-dual input::-webkit-slider-runnable-track{height:26px;background:transparent}' +
    '.sv-dual input::-webkit-slider-thumb{-webkit-appearance:none;pointer-events:auto;width:16px;height:16px;' +
    'margin-top:5px;border-radius:50%;background:#fff;border:2px solid #D92D20;' +
    'box-shadow:0 1px 4px rgba(11,46,79,.3);cursor:ew-resize}' +
    '.sv-dual input::-moz-range-track{height:26px;background:transparent}' +
    '.sv-dual input::-moz-range-thumb{pointer-events:auto;width:12px;height:12px;border-radius:50%;background:#fff;' +
    'border:2px solid #D92D20;box-shadow:0 1px 4px rgba(11,46,79,.3);cursor:ew-resize}' +

    '.sv-busca-pop{position:absolute;top:calc(100% + 8px);right:12px;width:min(360px,calc(100vw - 40px));' +
    'max-height:min(460px,70vh);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--line-2);' +
    'border-radius:10px;box-shadow:0 18px 44px rgba(11,46,79,.22);z-index:41;color:var(--ink);text-align:left;overflow:hidden}' +
    '.sv-busca-form{display:flex;gap:6px;padding:9px 10px;border-bottom:1px solid var(--line);background:var(--soft)}' +
    '.sv-busca-form input{flex:1;min-width:0;border:1px solid var(--line-2);border-radius:6px;padding:5px 8px;' +
    'font-size:12px;background:var(--bg)}' +
    '.sv-busca-res{overflow:auto;overscroll-behavior:contain;flex:1;min-height:0}' +
    '.sv-busca-item{display:block;width:100%;text-align:left;border:none;border-bottom:1px solid var(--line);' +
    'background:var(--bg);padding:8px 11px;cursor:pointer;font:inherit}' +
    '.sv-busca-item:hover{background:var(--soft)}' +
    '.sv-busca-item b{display:block;font-size:11.5px;color:var(--ink)}' +
    '.sv-busca-item span{display:block;font-size:10.5px;color:var(--mut);overflow:hidden;text-overflow:ellipsis;' +
    'white-space:nowrap}' +
    '.sv-busca-vazio{padding:14px 12px;font-size:11.5px;color:var(--mut);text-align:center}' +

    '.sv-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:12px 14px;background:var(--soft);' +
    'border-bottom:1px solid var(--line)}' +
    '.sv-kpi{appearance:none;text-align:left;cursor:pointer;background:var(--bg);border:1px solid var(--line);' +
    'border-radius:var(--r);padding:10px 11px 9px;min-width:0;transition:border-color .15s ease,box-shadow .15s ease,transform .12s ease}' +
    '.sv-kpi:hover{border-color:var(--line-2);box-shadow:0 3px 10px rgba(11,46,79,.08);transform:translateY(-1px)}' +
    '.sv-kpi.on{border-color:var(--acc);box-shadow:0 0 0 1px var(--acc) inset,0 4px 12px rgba(29,111,165,.16)}' +
    '.sv-kpi .sv-n{display:block;font-family:var(--din);font-size:26px;font-weight:600;line-height:1;' +
    'letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:var(--nav)}' +
    '.sv-kpi.sv-late .sv-n{color:var(--late)}' +
    '.sv-kpi.sv-today .sv-n{color:var(--today)}' +
    '.sv-kpi .sv-k{display:block;margin-top:5px;font-size:10.5px;font-weight:500;color:var(--mut);white-space:nowrap;' +
    'overflow:hidden;text-overflow:ellipsis}' +

    '.sv-sec{padding:13px 14px;border-bottom:1px solid var(--line)}' +
    '.sv-sec.soft{background:var(--soft)}' +
    '.sv-sec-h{display:flex;align-items:center;gap:8px;font-size:11px;font-weight:700;letter-spacing:.02em;' +
    'text-transform:none;color:var(--mut);margin-bottom:9px}' +
    '.sv-sec-h .sv-sp{flex:1}' +
    '.sv-sec-h button{border:none;background:transparent;color:var(--acc);font-size:10px;font-weight:700;cursor:pointer;' +
    'letter-spacing:.02em;text-transform:none;padding:3px 5px;border-radius:5px}' +
    '.sv-sec-h button:hover{background:var(--acc-soft)}' +
    '.sv-sec-h .sv-fold-b{display:flex;align-items:center;gap:6px;padding:0;color:inherit;' +
    'font-size:inherit;letter-spacing:inherit;text-transform:inherit}' +
    '.sv-sec-h .sv-fold-b:hover{background:transparent;color:var(--acc)}' +
    '.sv-caret{display:inline-flex;transition:transform .15s}' +
    '.sv-fold.closed > .sv-sec-h .sv-caret{transform:rotate(180deg)}' +
    '.sv-fold.closed > :not(.sv-sec-h){display:none}' +

    '.sv-date-filter{display:flex;align-items:center;gap:11px;background:var(--soft-2);border:1px solid var(--line);' +
    'border-radius:var(--r);padding:10px 11px;cursor:pointer;transition:border-color .15s ease,background .15s ease}' +
    '.sv-date-filter:hover{border-color:var(--acc)}' +
    '.sv-date-filter.on{background:var(--acc-soft);border-color:var(--acc)}' +
    '.sv-date-ico{width:32px;height:32px;flex:0 0 auto;border-radius:7px;background:var(--nav);color:#fff;' +
    'display:flex;align-items:center;justify-content:center}' +
    '.sv-date-main{flex:1;min-width:0}' +
    '.sv-date-lbl{font-size:10.5px;color:var(--mut);font-weight:500}' +
    '.sv-date-val{font-family:var(--din);font-size:15px;font-weight:600;letter-spacing:.01em;color:var(--nav)}' +
    '.sv-date-hint{font-size:10px;color:var(--mut);margin-top:2px}' +
    '.sv-date-open{border:1px solid var(--line-2);background:var(--bg);border-radius:6px;padding:5px 10px;' +
    'font-size:10.5px;cursor:pointer;color:var(--ink-2);white-space:nowrap}' +
    '.sv-date-open:hover{border-color:var(--acc);color:var(--acc)}' +
    '.sv-date-pop{margin-top:9px;display:flex;align-items:center;gap:8px;background:var(--bg);border:1px solid var(--line-2);' +
    'border-radius:var(--r);padding:8px 10px}' +
    '.sv-date-pop input[type=date]{flex:1;min-width:0;height:31px;border:1px solid var(--line-2);border-radius:6px;' +
    'padding:0 8px;background:var(--bg);font-size:12px}' +

    '.sv-map-tools{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}' +
    '.sv-tool-sq{width:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;' +
    'padding:5px 3px;border:1px solid var(--line);border-radius:var(--r);background:var(--soft);' +
    'color:var(--ink-2);cursor:pointer;opacity:.85;transition:background .15s ease,border-color .15s ease,color .15s ease,opacity .15s ease}' +
    '.sv-tool-sq:hover{border-color:var(--acc);background:var(--acc-soft);color:var(--acc);opacity:1}' +
    '.sv-tool-sq.on{border-color:var(--acc);background:var(--acc);color:#fff;opacity:1}' +
    '.sv-tool-sq svg{width:16px;height:16px}' +
    '.sv-tool-sq[hidden]{display:none}' +
    '.sv-tool-sq .sv-tl{font-family:var(--sans);font-size:9.5px;font-weight:600;letter-spacing:0}' +

    '.sv-layer-row{display:flex;align-items:center;gap:11px;padding:10px 12px;border:1px solid var(--line);' +
    'border-radius:var(--r);background:var(--bg)}' +
    '.sv-layer-row .sv-tico{width:30px;height:30px;flex:0 0 auto;border-radius:8px;background:var(--soft-2);' +
    'color:var(--ink-2);display:flex;align-items:center;justify-content:center}' +
    '.sv-layer-row .sv-tt{font-family:var(--din);font-size:12.5px;font-weight:600}' +
    '.sv-layer-row .sv-td{font-size:10px;color:var(--mut);margin-top:1px}' +

    '.sv-toggle{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:11.5px;color:var(--ink-2);' +
    'user-select:none;flex:0 0 auto}' +
    '.sv-switch{position:relative;width:32px;height:18px;flex:0 0 auto;border-radius:10px;background:#C3CFDA;' +
    'transition:background .18s ease}' +
    '.sv-switch::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;' +
    'background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .18s ease}' +
    '.sv-toggle input{position:absolute;opacity:0;pointer-events:none}' +
    '.sv-toggle input:checked + .sv-switch{background:var(--acc)}' +
    '.sv-toggle input:checked + .sv-switch::after{transform:translateX(14px)}' +

    '.sv-region{display:flex;align-items:stretch;gap:0;border:1px solid var(--line-2);border-radius:var(--r);overflow:hidden}' +
    '.sv-region button{flex:1;min-width:0;border:none;background:var(--bg);padding:6px 6px;cursor:pointer;' +
    'font-size:11px;font-weight:600;color:var(--mut);border-right:1px solid var(--line);' +
    'display:flex;align-items:center;justify-content:center;gap:6px;transition:background .15s ease,color .15s ease}' +
    '.sv-region button:last-child{border-right:none}' +
    '.sv-region button:hover{background:var(--soft-2);color:var(--ink)}' +
    '.sv-region button.on{background:var(--nav);color:#fff}' +
    '.sv-region button.on[data-zona=norte]{background:var(--norte)}' +
    '.sv-region button.on[data-zona=sul]{background:var(--sul)}' +
    '.sv-region .sv-rc{font-variant-numeric:tabular-nums;font-size:10px;opacity:.85;font-weight:600;' +
    'background:rgba(0,0,0,.06);border-radius:4px;padding:1px 5px}' +
    '.sv-region button.on .sv-rc{background:rgba(255,255,255,.22)}' +
    '.sv-region-bar{display:flex;height:4px;margin-top:9px;border-radius:2px;overflow:hidden;background:var(--line)}' +
    '.sv-region-bar i{display:block;height:100%}' +
    '.sv-grupos{display:flex;flex-direction:column;gap:6px}' +
    '.sv-grupo{display:flex;flex-direction:column;gap:7px;border:1px solid var(--line-2);border-radius:var(--r);' +
    'background:var(--bg);padding:8px 9px;cursor:pointer}' +
    '.sv-grupo.on{border-color:var(--acc);background:var(--acc-soft)}' +
    '.sv-grupo-top{display:flex;align-items:center;gap:8px}' +
    '.sv-grupo-dot{width:11px;height:11px;border-radius:3px;flex:0 0 auto}' +
    '.sv-grupo-nome{flex:1;min-width:0;font-size:12px;font-weight:600;color:var(--ink);overflow:hidden;' +
    'text-overflow:ellipsis;white-space:nowrap}' +
    '.sv-grupo-nome em{display:block;font-style:normal;font-size:10px;color:var(--mut);font-weight:500}' +
    '.sv-grupo-sep{border:1px solid var(--acc);background:var(--acc-soft);color:var(--acc);font-size:11px;' +
    'font-weight:700;padding:6px 8px;border-radius:6px;cursor:pointer}' +
    '.sv-grupo-sep:hover{background:var(--acc);color:#fff}' +
    '.sv-grupo-sep:disabled{opacity:.55;cursor:default;background:var(--soft-2);border-color:var(--line-2);' +
    'color:var(--mut)}' +

    '.sv-tabs{display:flex;gap:2px;padding:0 14px;background:var(--bg);border-bottom:1px solid var(--line);' +
    'overflow-x:auto;scrollbar-width:none}' +
    '.sv-tabs::-webkit-scrollbar{display:none}' +
    '.sv-tabs button{flex:0 0 auto;border:none;background:transparent;font-size:12.5px;font-weight:600;color:var(--mut);' +
    'padding:12px 10px 11px;border-bottom:2px solid transparent;cursor:pointer;display:flex;align-items:center;gap:6px;' +
    'white-space:nowrap}' +
    '.sv-tabs button:hover{color:var(--ink)}' +
    '.sv-tabs button.on{color:var(--nav);border-bottom-color:var(--nav)}' +
    '.sv-tn{font-weight:600;font-variant-numeric:tabular-nums;font-size:10px;color:var(--mut);background:var(--soft-2);' +
    'border-radius:4px;padding:1px 5px}' +
    '.sv-tabs button.on .sv-tn{background:var(--acc-soft);color:var(--acc)}' +

    '.sv-filters{position:relative;display:flex;flex-wrap:wrap;gap:7px;padding:11px 14px;background:var(--soft);' +
    'border-bottom:1px solid var(--line)}' +
    '.sv-fbar{position:relative;display:flex;gap:7px;width:100%}' +
    '.sv-fbtn{flex:1;display:flex;align-items:center;justify-content:space-between;gap:7px;height:33px;padding:0 11px;' +
    'border:1px solid var(--line-2);border-radius:7px;background:var(--bg);color:var(--ink-2);cursor:pointer;' +
    'font-size:11.5px;min-width:0;transition:border-color .15s ease,background .15s ease}' +
    '.sv-fbtn:hover{border-color:var(--acc)}' +
    '.sv-fbtn.on{border-color:var(--acc);color:var(--acc);background:var(--acc-soft)}' +
    '.sv-fb{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;font-size:11px}' +
    '.sv-pop{position:absolute;top:37px;left:0;right:0;max-height:min(62vh,460px);overflow:auto;overscroll-behavior:contain;' +
    'background:var(--bg);border:1px solid var(--line-2);border-radius:9px;box-shadow:0 16px 38px rgba(11,46,79,.18);' +
    'z-index:14;padding:0 0 4px}' +
    '.sv-pop-hdr{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:7px;padding:9px 11px;' +
    'border-bottom:1px solid var(--line);background:var(--bg);font-size:11px;box-shadow:0 2px 6px rgba(11,46,79,.05)}' +
    '#sv-srv-pop{position:fixed;left:auto;right:auto;top:auto;pointer-events:auto;z-index:60;' +
    'width:min(720px,calc(100vw - 24px));' +
    'max-height:none;overflow:visible;display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));' +
    'align-content:start;gap:0 10px;padding:0 0 6px}' +
    '#sv-eq-pop{position:fixed;left:auto;right:auto;top:auto;pointer-events:auto;z-index:60;' +
    'width:min(380px,calc(100vw - 24px));max-height:min(62vh,460px);overflow:auto}' +
    '#sv-srv-pop .sv-pop-hdr,#sv-srv-pop .sv-presets{grid-column:1/-1}' +
    '#sv-srv-pop .sv-srvgrp{break-inside:avoid;min-width:0}' +
    '#sv-srv-pop .sv-srvgrp-hdr{border-top:1px solid var(--line)}' +
    '#sv-srv-pop .sv-srvgrp:first-of-type .sv-srvgrp-hdr{border-top:none}' +
    '.sv-pop-hdr b{flex:1;font-weight:600;color:var(--nav)}' +
    '.sv-pop-hdr .sv-edit-srv{border:1px solid var(--line-2);background:var(--bg);border-radius:6px;' +
    'padding:2px 8px;font-size:10px;font-weight:700;cursor:pointer;color:var(--ink-2)}' +
    '.sv-pop-hdr .sv-edit-srv.on{background:var(--acc);border-color:var(--acc);color:#fff}' +
    '.sv-opt{display:flex;align-items:center;gap:8px;padding:7px 11px;font-size:12px;cursor:pointer}' +
    '.sv-opt:hover{background:var(--soft)}' +
    '.sv-opt input,.sv-srvgrp-lbl input{margin:0;width:13px;height:13px;accent-color:var(--acc);flex:0 0 auto}' +
    '.sv-opt-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.sv-opt-n{color:var(--mut);font-variant-numeric:tabular-nums;font-size:10px}' +
    '.sv-srvgrp-hdr{display:flex;align-items:center;gap:9px;background:var(--soft);border-top:1px solid var(--line);' +
    'padding:9px 11px}' +
    '.sv-srvgrp:first-child .sv-srvgrp-hdr{border-top:none}' +
    '.sv-srvgrp-lbl{display:flex;align-items:center;gap:9px;flex:1;min-width:0;cursor:pointer;' +
    'font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-2)}' +
    '.sv-srvgrp-lbl span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.sv-srvgrp-item{padding-left:33px}.sv-srvgrp-item .sv-opt-t{font-size:11px}' +
    '.sv-presets{padding:8px 10px;border-bottom:1px solid var(--line);background:var(--soft)}' +
    '.sv-presets-hdr{display:flex;align-items:center;gap:6px;margin-bottom:5px;font-size:9.5px;font-weight:700;' +
    'letter-spacing:.07em;text-transform:uppercase;color:var(--mut)}' +
    '.sv-presets-ttl{flex:1}' +
    '.sv-presets-list{display:flex;flex-direction:column;gap:4px}' +
    '.sv-preset{display:flex;align-items:center;gap:4px;padding:3px 4px 3px 8px;background:var(--bg);' +
    'border:1px solid var(--line);border-radius:6px;cursor:pointer;transition:background .12s ease,border-color .12s ease}' +
    '.sv-preset:hover{background:var(--acc-soft);border-color:var(--acc)}' +
    '.sv-preset.on{border-color:var(--acc);background:var(--acc-soft);box-shadow:0 0 0 1px var(--acc) inset}' +
    '.sv-preset-name{flex:1;min-width:0;font-size:11px;font-weight:600;color:var(--ink);overflow:hidden;' +
    'text-overflow:ellipsis;white-space:nowrap}' +
    '.sv-preset.on .sv-preset-name{color:var(--acc)}' +
    '.sv-preset .sv-mini{width:22px;height:22px}' +
    '.sv-preset-n{font-size:9.5px;color:var(--mut);white-space:nowrap;font-variant-numeric:tabular-nums}' +
    '.sv-preset-edit{display:flex;flex-direction:column;gap:2px;padding:6px;border:1px solid var(--acc);' +
    'border-radius:6px;background:var(--bg)}' +
    '.sv-preset-edit input[type=text]{height:26px;padding:0 7px;border:1px solid var(--line-2);border-radius:5px;' +
    'font:inherit;font-size:11.5px;color:var(--ink);min-width:0}' +
    '.sv-preset-edit .sv-opt{padding:2px 2px;font-size:11px}' +
    '.sv-preset-edit .sv-opt input{width:13px;height:13px}' +
    '.sv-preset-edit-acts{display:flex;gap:6px;justify-content:flex-end;padding-top:3px}' +
    '.sv-preset-edit-acts .sv-mini{width:auto;padding:0 8px}' +
    '.sv-presets-vazio{padding:3px 1px;font-size:10.5px;color:var(--mut)}' +
    '.sv-chips{display:flex;flex-wrap:wrap;gap:6px;width:100%}' +
    '.sv-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line-2);border-radius:7px;' +
    'padding:5px 10px;font-size:10.5px;color:var(--ink-2);cursor:pointer;user-select:none;background:var(--bg)}' +
    '.sv-chip:hover{border-color:var(--acc)}' +
    '.sv-chip input{margin:0;width:12px;height:12px;accent-color:var(--acc)}' +
    '.sv-chip.on{border-color:var(--acc);color:var(--acc);background:var(--acc-soft);font-weight:600}' +

    '.sv-list{background:var(--bg);padding-bottom:8px}' +
    '.sv-sec-h.sticky{position:sticky;top:52px;z-index:12;background:var(--soft);padding:10px 14px;margin:0;' +
    'border-bottom:1px solid var(--line);border-top:1px solid var(--line)}' +

    /* Equipes */
    '.sv-cards{display:flex;flex-direction:column}' +
    '.sv-card{display:flex;align-items:stretch;width:100%;border:none;border-bottom:1px solid var(--line);' +
    'background:var(--bg);text-align:left;padding:0;cursor:pointer;font:inherit;color:var(--ink);transition:background .12s ease}' +
    '.sv-card:hover{background:var(--soft)}' +
    '.sv-card-bar{width:4px;flex:0 0 4px;background:#9AA7B4}' +
    '.sv-card-main{flex:1;min-width:0;padding:12px 10px 11px 12px;display:flex;flex-direction:column;gap:5px}' +
    '.sv-card-name{display:flex;align-items:center;gap:9px;font-family:var(--din);font-size:14px;font-weight:600;line-height:1.2}' +
    '.sv-card-n{margin-left:auto;font-family:var(--din);font-size:20px;font-weight:600;line-height:1;color:var(--nav);' +
    'font-variant-numeric:tabular-nums}' +
    '.sv-card-stats{display:flex;flex-wrap:wrap;gap:3px 10px;font-size:10.5px;color:var(--mut)}' +
    '.sv-cd-late{color:var(--late);font-weight:600}.sv-cd-today{color:var(--today);font-weight:600}' +
    '.sv-cd-fut{color:var(--ok)}.sv-cd-route{color:var(--acc);font-weight:600}.sv-cd-rel{color:var(--ok);font-weight:600}' +
    '.sv-card-go{display:flex;align-items:center;padding:0 13px;color:#A9B6C2;transition:color .12s ease,transform .15s ease}' +
    '.sv-card:hover .sv-card-go{color:var(--nav)}' +
    '.sv-card.open{background:var(--soft)}' +
    '.sv-card.open .sv-card-go{color:var(--nav);transform:rotate(90deg)}' +
    '.sv-card-eye{width:24px;height:24px;flex:0 0 auto;align-self:center;margin:0 2px;padding:0;border:1px solid var(--line-2);' +
    'border-radius:6px;background:var(--bg);color:var(--ink-2);cursor:pointer;display:inline-flex;align-items:center;' +
    'justify-content:center;transition:background .12s ease,border-color .12s ease,color .12s ease}' +
    '.sv-card-eye:hover{border-color:var(--acc);color:var(--acc);background:var(--acc-soft)}' +
    '.sv-card-eye.off{border-color:var(--late);color:var(--late);background:var(--late-soft)}' +

    /* Linha de servico */
    '.sv-item{display:grid;grid-template-columns:30px 54px minmax(0,1fr) 34px;column-gap:9px;align-items:start;' +
    'padding:9px 13px 9px 9px;border-bottom:1px solid var(--line);cursor:pointer;background:var(--bg);' +
    'transition:background .12s ease}' +
    '.sv-item:hover{background:var(--soft)}' +
    '.sv-ord{font-family:var(--din);font-size:11px;font-weight:600;color:var(--acc);font-variant-numeric:tabular-nums;' +
    'padding-top:5px;text-align:right;min-height:16px}' +
    '.sv-date{font-size:9.5px;color:var(--mut);line-height:1.3;font-variant-numeric:tabular-nums;padding:4px 4px 3px;' +
    'border-radius:7px;text-align:center;background:var(--soft-2)}' +
    '.sv-date b{display:block;font-family:var(--din);font-size:12px;font-weight:600;color:var(--ink);letter-spacing:.01em}' +
    '.sv-item.sv-late .sv-date{background:var(--late-soft)}.sv-item.sv-late .sv-date b{color:var(--late)}' +
    '.sv-item.sv-today .sv-date{background:var(--today-soft)}.sv-item.sv-today .sv-date b{color:var(--today)}' +
    '.sv-item.sv-fut .sv-date{background:var(--ok-soft)}.sv-item.sv-fut .sv-date b{color:var(--ok)}' +
    '.sv-main{min-width:0}' +
    '.sv-l1{display:flex;align-items:center;gap:7px;min-width:0}' +
    '.sv-tag{flex:0 0 auto;font-size:9.5px;font-weight:700;padding:1.5px 6px;border-radius:4px;background:var(--soft-2);' +
    'color:var(--ink-2);letter-spacing:.03em}' +
    '.sv-eq{font-family:var(--din);font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.sv-doc{margin-left:auto;font-size:10px;color:var(--mut);font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.sv-addr{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:3px;' +
    'font-size:12.5px;line-height:1.38;color:var(--ink)}' +
    '.sv-meta{margin-top:3px;font-size:10px;color:var(--mut);font-variant-numeric:tabular-nums;' +
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.sv-rowacts{display:flex;flex-direction:column;gap:4px;align-items:center}' +
    '.sv-add{width:28px;height:28px;border:1px solid var(--line-2);background:var(--bg);color:var(--acc);border-radius:7px;' +
    'padding:0;cursor:pointer;display:flex;align-items:center;justify-content:center;' +
    'transition:background .12s ease,border-color .12s ease,color .12s ease}' +
    '.sv-add:hover{background:var(--acc-soft);border-color:var(--acc)}' +
    '.sv-add.on{background:var(--ok);border-color:var(--ok);color:#fff}' +
    '.sv-mini{width:26px;height:22px;border:1px solid transparent;background:transparent;color:var(--mut);border-radius:5px;' +
    'padding:0;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}' +
    '.sv-mini:hover{border-color:var(--line-2);color:var(--ink)}' +
    '.sv-mini.on{background:var(--acc-soft);color:var(--acc);border-color:var(--acc)}' +
    '.sv-mini.danger:hover{border-color:var(--late);color:var(--late);background:var(--late-soft)}' +
    '.sv-mini.safe:hover{border-color:var(--acc);color:var(--acc);background:var(--acc-soft)}' +
    '.sv-item.sv-extra .sv-tag{background:var(--acc-soft);color:var(--acc)}' +
    '.sv-item.sv-miss .sv-addr{color:var(--late)}' +
    '.sv-item.sv-fut{cursor:default}' +
    '.sv-item.sv-fora-corte{background:var(--soft);color:var(--mut)}' +
    '.sv-item.sv-fora-corte .sv-date{background:transparent;border:1px dashed var(--line-2)}' +
    '.sv-item.sv-fora-corte .sv-date b,.sv-item.sv-fora-corte .sv-addr,.sv-item.sv-fora-corte .sv-meta{color:var(--mut)}' +
    '.sv-item.sv-fora-corte .sv-tag{background:var(--ok-soft);color:var(--ok)}' +
    '.sv-item.sv-fora-corte .sv-ord{color:var(--ok)}' +
    '.sv-item.sv-fora-corte .sv-rowacts{display:none}' +
    '.sv-alerta-rlnr{position:relative;z-index:1;box-shadow:inset 0 0 0 2px #D92D20,0 0 0 3px rgba(217,45,32,.34)!important;' +
    'animation:sv-rlnr-blink var(--sv-rlnr-ms,1s) steps(1,end) infinite!important}' +
    '.sv-alerta-rlnr.sv-alerta-estatico{animation:none!important}' +
    '@keyframes sv-rlnr-blink{' +
    '0%,49%{box-shadow:inset 0 0 0 3px #D92D20,0 0 0 4px rgba(217,45,32,.40)}' +
    '50%,100%{box-shadow:inset 0 0 0 2px rgba(217,45,32,.20),0 0 0 1px rgba(217,45,32,.12)}}' +
    '.sv-card.oculta .sv-card-main{opacity:.7}' +
    '.sv-cd-mut{color:var(--mut)}' +
    '.sv-eqacts{display:flex;flex-wrap:wrap;gap:6px;padding:9px 12px;background:var(--soft);border-bottom:1px solid var(--line)}' +
    '.sv-rbtn{border:1px solid var(--line-2);background:var(--bg);border-radius:6px;font-size:10.5px;' +
    'padding:5px 10px;cursor:pointer;color:var(--ink-2);white-space:nowrap;font-family:var(--sans)}' +
    '.sv-rbtn:hover{border-color:var(--acc);color:var(--acc);background:var(--acc-soft)}' +
    '.sv-lote-card[data-lotecard]{cursor:pointer}' +
    '.sv-lote-card[role="button"]:focus-visible{outline:2px solid var(--acc);outline-offset:-2px}' +

    /* Lotes */
    '.sv-lotes{padding:0 0 6px}' +
    '.sv-lote-card{display:flex;align-items:stretch;border-bottom:1px solid var(--line);background:var(--bg)}' +
    '.sv-lote-card.oculta .sv-lote-main{opacity:.7}' +
    '.sv-lote-bar{width:4px;flex:0 0 4px;background:var(--today)}' +
    '.sv-lote-main{flex:1;min-width:0;padding:11px 10px 11px 12px;display:flex;flex-direction:column;gap:6px}' +
    '.sv-lote-name{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;color:var(--ink);min-width:0}' +
    '.sv-lote-name span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.sv-lote-acts{display:flex;gap:6px;flex-wrap:wrap;align-items:center}' +
    '.sv-btn-sm{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line-2);background:var(--bg);' +
    'border-radius:6px;font-size:10.5px;padding:5px 10px;cursor:pointer;color:var(--ink-2);white-space:nowrap}' +
    '.sv-btn-sm:hover{border-color:var(--acc);color:var(--acc);background:var(--acc-soft)}' +
    '.sv-btn-sm.primary{background:var(--nav);border-color:var(--nav);color:#fff;font-weight:600}' +
    '.sv-btn-sm.primary:hover{background:var(--nav-2);color:#fff}' +
    '.sv-btn-sm.danger:hover{border-color:var(--late);color:var(--late);background:var(--late-soft)}' +

    /* Tutorial */ +
    '.sv-tutorial{display:flex;flex-direction:column;gap:6px;padding:2px 0}' +
    '.sv-tut-intro{margin:0 0 4px;font-size:11.5px;color:var(--mut)}' +
    '.sv-tut-item{border:1px solid var(--line);border-radius:7px;background:var(--bg);padding:0}' +
    '.sv-tut-item > summary{cursor:pointer;padding:8px 11px;font-size:12px;font-weight:600;color:var(--ink);' +
    'list-style:none;display:flex;align-items:center;gap:8px}' +
    '.sv-tut-item > summary::-webkit-details-marker{display:none}' +
    '.sv-tut-item > summary::before{content:"+";display:inline-flex;align-items:center;justify-content:center;' +
    'width:16px;height:16px;border-radius:4px;background:var(--acc-soft);color:var(--acc);font-weight:700;font-size:12px}' +
    '.sv-tut-item[open] > summary::before{content:"-"}' +
    '.sv-tut-item > p{margin:0;padding:0 11px 9px 35px;font-size:11.5px;line-height:1.5;color:var(--ink-2)}' +
    '.sv-tut-item b{color:var(--nav)}' +
    '.sv-tut-sec{margin:12px 0 3px;font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;' +
    'color:var(--acc)}' +
    '.sv-tut-sec:first-child{margin-top:0}' +
    '.sv-help-pop{bottom:126px;height:min(440px,60vh)}' +
    '.sv-tut-body{overflow:auto;overscroll-behavior:contain;flex:1;min-height:0;padding:10px 12px}' +

    /* Extras / Arquivados / Detalhe */
    '.sv-form{display:flex;gap:7px;padding:12px 14px;background:var(--soft);border-bottom:1px solid var(--line)}' +
    '.sv-form input{flex:1;min-width:0;height:33px;border:1px solid var(--line-2);border-radius:7px;padding:0 10px;' +
    'background:var(--bg);font-size:12px}' +
    '.sv-empty{display:flex;flex-direction:column;align-items:center;gap:9px;padding:36px 22px;text-align:center;' +
    'color:var(--mut);font-size:12px}' +
    '.sv-empty b{color:var(--ink-2);font-size:13px}' +
    '.sv-detail-hdr{display:flex;align-items:center;gap:9px;padding:11px 14px;border-bottom:1px solid var(--line);' +
    'position:sticky;top:52px;z-index:12;background:var(--bg)}' +
    '.sv-back{width:29px;height:29px;flex:0 0 auto;border:1px solid var(--line-2);border-radius:7px;background:var(--bg);' +
    'color:var(--nav);padding:0;cursor:pointer;display:flex;align-items:center;justify-content:center}' +
    '.sv-back:hover{background:var(--soft)}' +
    '.sv-detail-ttl{flex:1;min-width:0;font-family:var(--din);font-size:14.5px;font-weight:600;line-height:1.25}' +
    '.sv-detail-sub{display:block;margin-top:1px;font-family:var(--sans);font-size:10.5px;font-weight:400;color:var(--mut)}' +
    '.sv-dl{padding:12px 14px;display:flex;flex-direction:column;gap:0}' +
    '.sv-dl-row{display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--line)}' +
    '.sv-dl-row:last-child{border-bottom:none}' +
    '.sv-dl-k{flex:0 0 118px;font-size:10.5px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--mut)}' +
    '.sv-dl-v{flex:1;min-width:0;font-size:12.5px;color:var(--ink)}' +
    '.sv-detail-acts{display:flex;flex-wrap:wrap;gap:6px;padding:12px 14px;background:var(--soft);border-top:1px solid var(--line)}' +

    /* Rodape fixo */
    '.sv-msg{position:sticky;top:52px;z-index:18;padding:7px 14px;font-size:10.5px;color:var(--acc);' +
    'background:var(--acc-soft);border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}' +

    '.sv-wb{pointer-events:auto;position:absolute;left:0;top:0;width:min(600px,94vw);max-height:min(80vh,700px);' +
    'background:var(--bg);border:1px solid var(--line-2);border-radius:11px;box-shadow:0 26px 70px rgba(11,46,79,.30);' +
    'display:flex;flex-direction:column;z-index:2147483008}' +
    '.sv-wb-body{display:flex;flex-direction:column;min-height:0;flex:1 1 auto;overflow:hidden}' +
    '.sv-wb-name{display:flex;align-items:center;gap:9px;padding:10px 13px;border-bottom:1px solid var(--line)}' +
    '.sv-wb-name label{font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--mut);' +
    'white-space:nowrap}' +
    '.sv-wb-name input{flex:1;min-width:0;height:31px;border:1px solid var(--line-2);border-radius:7px;font-size:12px;' +
    'padding:0 10px;background:var(--bg)}' +
    '.sv-wb-search{display:flex;gap:6px;padding:8px 10px;border-bottom:1px solid var(--line);background:var(--bg)}' +
    '.sv-wb-search input{flex:1;min-width:0;height:29px;border:1px solid var(--line-2);border-radius:7px;font-size:11.5px;' +
    'padding:0 9px;background:var(--bg)}' +
    '.sv-wb-ttl{padding:9px 13px;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;' +
    'color:var(--mut);background:var(--soft);border-bottom:1px solid var(--line);display:flex;gap:8px;align-items:center}' +
    '.sv-wb-ttl .sv-hint{font-weight:400;text-transform:none;letter-spacing:0;color:var(--mut)}' +
    '.sv-wb-list{overflow:auto;flex:1 1 auto;min-height:0;overscroll-behavior:contain}' +
    '.sv-wb-item{display:flex;align-items:center;gap:9px;padding:8px 12px;border-bottom:1px solid var(--line);' +
    'font-size:11.5px;min-width:0;background:var(--bg)}' +
    '.sv-wb-item[data-wb-pool]{cursor:pointer}' +
    '.sv-wb-item[data-wb-pool]:hover{background:var(--acc-soft)}' +
    '.sv-wb-seq{flex:0 0 auto;width:24px;height:24px;border:none;padding:0;border-radius:6px;background:var(--nav);color:#fff;' +
    'cursor:pointer;font-family:var(--din);font-size:10.5px;font-weight:600;display:flex;align-items:center;' +
    'justify-content:center;font-variant-numeric:tabular-nums}' +
    '.sv-wb-seq.anc{background:var(--today)}' +
    '.sv-wb-seq:hover{background:var(--nav-2)}' +
    '.sv-wb-item .sv-wb-main{flex:1;min-width:0}' +
    '.sv-wb-item .sv-wb-rua{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11.5px}' +
    '.sv-wb-item .sv-wb-sub{font-size:9.5px;color:var(--mut);font-variant-numeric:tabular-nums}' +
    '.sv-wb-obs{flex:0 1 auto;max-width:38%;font-size:9px;line-height:1.25;color:var(--mut);text-align:right;' +
    'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}' +
    '.sv-wb-tag{font-size:9px;font-weight:700;padding:1.5px 6px;border-radius:5px;background:var(--soft-2);color:var(--mut);' +
    'white-space:nowrap}' +
    '.sv-wb-tag.sv-late{background:var(--late-soft);color:var(--late)}' +
    '.sv-wb-tag.sv-today{background:var(--today-soft);color:var(--today)}' +
    '.sv-wb-tag.sv-fut{background:var(--ok-soft);color:var(--ok)}' +
    '.sv-wb-ord{width:48px;height:27px;border:1px solid var(--line-2);border-radius:6px;font-size:11px;text-align:center;' +
    'padding:0 3px;font-variant-numeric:tabular-nums}' +
    '.sv-wb-foot{display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:11px 20px 11px 13px;border-top:1px solid var(--line);' +
    'background:var(--soft);border-radius:0 0 11px 11px}' +
    '.sv-wb-foot .sv-sp{flex:1}' +
    '.sv-wb-msg{font-size:10.5px;color:var(--mut);width:100%}' +
    '.sv-wb-msg.erro{color:var(--late);font-weight:600}' +
    '.sv-wb-confirm{display:flex;align-items:center;gap:7px;flex-wrap:wrap;width:100%;padding:7px 9px;' +
    'border:1px solid #EBC4C0;background:var(--late-soft);border-radius:7px}' +
    '.sv-wb-confirm[hidden]{display:none}' +
    '.sv-wb-confirm span{font-size:10.5px;color:var(--ink-2)}' +
    '.sv-wb-drawer{position:absolute;top:0;right:calc(100% + 9px);width:310px;max-height:min(80vh,700px);display:flex;' +
    'flex-direction:column;background:var(--bg);border:1px solid var(--line-2);border-radius:11px;' +
    'box-shadow:0 16px 40px rgba(11,46,79,.22);overflow:hidden;z-index:1}' +
    '.sv-wb.dir-right .sv-wb-drawer{right:auto;left:calc(100% + 9px)}' +
    '.sv-wb-drawer[hidden]{display:none}' +
    '.sv-wb-resize{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;z-index:3;' +
    'background:transparent;touch-action:none;border-radius:0 0 11px 0}' +
    '.sv-wb-resize::after{content:"";position:absolute;right:3px;bottom:3px;width:9px;height:9px;' +
    'border-right:2px solid var(--mut);border-bottom:2px solid var(--mut);border-radius:0 0 2px 0;opacity:.7}' +
    '.sv-wb-resize:hover::after{border-color:var(--acc);opacity:1}' +
    '.sv-wb-plus{display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;' +
    'background:var(--acc-soft);color:var(--acc);flex:0 0 auto}' +

    '.sv-laco-ask{pointer-events:auto;position:fixed;inset:0;z-index:2147483016;display:flex;align-items:center;' +
    'justify-content:center;background:rgba(11,46,79,.34);padding:18px}' +
    '.sv-laco-ask[hidden]{display:none}' +
    '.sv-laco-ask-box{width:min(420px,94vw);background:var(--bg);border:1px solid var(--line-2);border-radius:11px;' +
    'box-shadow:0 26px 70px rgba(11,46,79,.32);padding:16px 16px 13px;display:flex;flex-direction:column;gap:11px}' +
    '.sv-laco-ask-box b{font:600 15px/1.3 var(--din);color:var(--nav)}' +
    '.sv-laco-ask-txt{margin:0;font-size:12px;line-height:1.5;color:var(--ink-2)}' +
    '.sv-laco-ask-lotes{display:flex;flex-direction:column;gap:4px;max-height:132px;overflow:auto}' +
    '.sv-laco-ask-lotes span{font-size:11px;color:var(--ink-2);background:var(--soft);border:1px solid var(--line);' +
    'border-radius:6px;padding:4px 8px;display:flex;justify-content:space-between;gap:10px}' +
    '.sv-laco-ask-lotes em{font-style:normal;color:var(--mut);font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.sv-laco-ask-acts{display:flex;justify-content:flex-end;gap:7px;flex-wrap:wrap;margin-top:2px}' +

    '.sv-toasts{pointer-events:none;position:fixed;left:16px;bottom:16px;z-index:2147483020;display:flex;' +
    'flex-direction:column-reverse;gap:8px;max-width:min(380px,calc(100vw - 32px))}' +
    '.sv-toast{pointer-events:auto;display:flex;align-items:flex-start;gap:9px;background:var(--nav);color:#fff;' +
    'border-radius:9px;padding:10px 11px 10px 13px;font:12px/1.45 var(--sans);box-shadow:0 12px 32px rgba(11,46,79,.32);' +
    'border-left:4px solid var(--ok);animation:sv-toast-in .18s ease-out}' +
    '.sv-toast.erro{border-left-color:#F2867C}' +
    '.sv-toast.sistema{border-left-color:#F0B44C;background:#123C63}' +
    '.sv-toast.sistema .sv-toast-txt{font-weight:600}' +
    '.sv-toast.usuario{background:#42566A;border-left-color:#9FB2C2}' +
    '.sv-toast-txt{flex:1;min-width:0;overflow-wrap:anywhere}' +
    '.sv-toast-x{border:1px solid rgba(255,255,255,.3);background:transparent;color:#fff;border-radius:6px;' +
    'line-height:0;padding:5px;cursor:pointer}' +
    '.sv-toast-x:hover{background:rgba(255,255,255,.16);border-color:#fff}' +
    '@keyframes sv-toast-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}' +

    '.sv-drawbar{pointer-events:auto;position:absolute;left:50%;top:18px;transform:translateX(-50%);display:flex;' +
    'align-items:center;gap:10px;background:var(--bg);border:1px solid var(--line-2);border-radius:10px;' +
    'box-shadow:0 12px 30px rgba(11,46,79,.22);padding:9px 12px;z-index:2147483012;font-size:11.5px;max-width:min(560px,92vw)}' +
    '.sv-drawbar .sv-dotmode{width:10px;height:10px;border-radius:50%;flex:0 0 auto}' +
    '.sv-drawbar .sv-hint{color:var(--mut);font-size:11px}' +

    '.sv-fab{pointer-events:auto;position:absolute;right:18px;bottom:18px;background:var(--nav);color:#fff;border:none;' +
    'border-radius:9px;padding:12px 18px;font:600 12px var(--sans);cursor:pointer;box-shadow:0 10px 26px rgba(11,46,79,.32);' +
    'display:none;align-items:center;gap:8px;font-variant-numeric:tabular-nums}' +
    '.sv-fab.sv-fab-notif,.sv-fab.sv-fab-help{right:auto;bottom:18px;width:44px;height:44px;padding:0;border-radius:50%;' +
    'display:flex;align-items:center;justify-content:center;font:600 16px var(--sans);box-shadow:0 8px 22px rgba(11,46,79,.30)}' +
    '.sv-fab.sv-fab-notif{background:var(--nav)}.sv-fab.sv-fab-help{background:var(--acc);bottom:72px}' +
    '.sv-tools-fab{pointer-events:auto;position:absolute;top:18px;right:auto;display:flex;flex-direction:column;gap:6px;' +
    'padding:8px;border-radius:12px;background:rgba(255,255,255,.92);border:1px solid var(--line-2);' +
    'box-shadow:0 10px 26px rgba(11,46,79,.22);backdrop-filter:blur(6px)}' +
    '.sv-tool-fab{width:36px;height:36px;border:1px solid var(--line-2);background:var(--bg);border-radius:8px;' +
    'display:flex;align-items:center;justify-content:center;cursor:pointer;color:var(--ink-2)}' +
    '.sv-tool-fab:hover{border-color:var(--acc);color:var(--acc);background:var(--acc-soft)}' +
    '.sv-tool-fab.on{background:var(--acc);color:#fff;border-color:var(--acc)}' +
    '.sv-tool-fab svg{width:16px;height:16px}' +
    '.sv-tool-toggle{position:relative}' +
    '.sv-tool-toggle input{position:absolute;opacity:0;pointer-events:none}' +
    '.sv-tool-toggle .sv-switch{width:26px;height:14px}' +
    '.sv-tool-toggle .sv-switch::after{width:10px;height:10px;top:2px;left:2px}' +
    '.sv-tool-toggle input:checked + .sv-switch{background:var(--acc)}' +
    '.sv-tool-toggle input:checked + .sv-switch::after{transform:translateX(12px)}' +
    '.sv-tool-toggle:has(input:checked){background:var(--acc-soft);border-color:var(--acc);color:var(--acc)}' +
    '.sv-fab:hover{background:var(--nav-2)}' +
    '.sv-fab b{background:rgba(255,255,255,.2);border-radius:4px;padding:1px 6px}' +

    '@media (max-width:560px){.sv-wb{width:94vw}.sv-wb-drawer{width:min(270px,78vw)}}' +
    '@media (prefers-reduced-motion: reduce){*{transition:none!important;animation:none!important}}';

  // ============================ UI · CONSTRUCAO ============================
  function criarUI() {
    if (state.ui) return;
    const regiao = lerRegiao();
    state.regiao = regiao;

    const host = document.createElement('div');
    host.id = 'sv-host';
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;';
    (document.body || document.documentElement).appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML =
      '<style>' + CSS + '</style>' +
      '<div class="sv-resize" id="sv-resize" title="Arraste para redimensionar o painel"></div>' +
      '<div class="sv-panel" id="sv-panel">' +

      '  <div class="sv-hdr">' +
      '    <div class="sv-hdr-main">' +
      '      <div class="sv-eyebrow" id="sv-eyebrow">SIMO · ' + esc(regiao.nome) + '</div>' +
      '      <div class="sv-ttl" id="sv-ttl">Vencendo · ' + esc(regiao.nome) + '</div>' +
      '    </div>' +
      '    <div class="sv-stamp" id="sv-stamp"></div>' +
      '    <button class="sv-hbtn sv-cid-btn" id="sv-cidades" title="Filtrar cidades" aria-label="Filtrar cidades">' + ICON.pin + '<span class="sv-cid-n" id="sv-cid-n" hidden></span></button>' +
      '    <div class="sv-busca-pop sv-cid-pop" id="sv-cid-pop" hidden></div>' +
      '    <button class="sv-hbtn sv-busca-btn" id="sv-busca" title="Pesquisar UC, nota, documento ou rua" aria-label="Pesquisar">' + ICON.search + '</button>' +
      '    <button class="sv-hbtn" id="sv-refresh" title="Atualizar agora" aria-label="Atualizar">' + ICON.refresh + '</button>' +
      '    <button class="sv-hbtn" id="sv-close" title="Fechar" aria-label="Fechar">' + ICON.close + '</button>' +
      '    <div class="sv-busca-pop" id="sv-busca-pop" hidden>' +
      '      <div class="sv-busca-form">' +
      '        <input id="sv-busca-input" type="search" placeholder="UC, nota, documento ou rua" autocomplete="off" aria-label="Pesquisar serviço">' +
      '        <button type="button" class="sv-btn-sm primary" id="sv-busca-go">Buscar</button>' +
      '      </div>' +
      '      <div class="sv-busca-res" id="sv-busca-res"></div>' +
      '    </div>' +
      '    <div class="sv-prog" id="sv-prog" hidden><i></i></div>' +
      '  </div>' +

      '  <div class="sv-kpis" id="sv-kpis"></div>' +
      '  <div class="sv-msg" id="sv-status" role="status" aria-live="polite" hidden></div>' +
      '  <div class="sv-sec">' +
      '    <div class="sv-sec-h">Critério de vencimento</div>' +
      '    <div class="sv-date-filter on" id="sv-date-filter" role="button" tabindex="0" ' +
      'title="Todos os serviços com data até a data escolhida (inclusive)">' +
      '      <div class="sv-date-ico">' + ICON.calendar + '</div>' +
      '      <div class="sv-date-main">' +
      '        <div class="sv-date-lbl">Até a data</div>' +
      '        <div class="sv-date-val" id="sv-date-val">--</div>' +
      '        <div class="sv-date-hint">Corte inclusivo · mostra tudo até o dia escolhido</div>' +
      '      </div>' +
      '      <button class="sv-date-open" id="sv-date-open" type="button">Alterar</button>' +
      '    </div>' +
      '    <div class="sv-date-pop" id="sv-date-pop" hidden>' +
      '      <input type="date" id="sv-regra-dia" aria-label="Data do corte">' +
      '    </div>' +
      '  </div>' +

      /* Divisão geográfica */
      '  <div class="sv-sec">' +
      '    <div class="sv-sec-h">Divisão geográfica <span class="sv-sp"></span>' +
      '<button type="button" class="sv-mini" id="sv-zona-editar" hidden ' +
      'title="Editar a divisão arrastando a linha no mapa" aria-label="Editar divisão">' + ICON.pencil + '</button>' +
      '<button type="button" class="sv-mini danger" id="sv-zona-limpar" hidden ' +
      'title="Limpar a divisão" aria-label="Limpar divisão">' + ICON.trash + '</button></div>' +
      '    <div class="sv-region" role="group" aria-label="Região" ' +
      'title="Filtra os indicadores, a lista e o mapa pela região">' +
      '      <button type="button" data-zona="" class="on">Todas <span class="sv-rc" id="sv-rc-todas">0</span></button>' +
      '      <button type="button" data-zona="norte">Norte <span class="sv-rc" id="sv-rc-norte">0</span></button>' +
      '      <button type="button" data-zona="sul">Sul <span class="sv-rc" id="sv-rc-sul">0</span></button>' +
      '    </div>' +
      '    <div class="sv-region-bar" id="sv-region-bar"><i style="width:50%;background:var(--norte)"></i>' +
      '<i style="width:50%;background:var(--sul)"></i></div>' +
      '  </div>' +

      /* Ferramentas do mapa migradas para a toolbar flutuante. */

      /* Grupos de separação */
      '  <div class="sv-sec ' + dobraClass('grupos') + '" data-fold="grupos" id="sv-sec-grupos" hidden>' +
      '    <div class="sv-sec-h">' + foldBtn('grupos', 'Grupos', state.grupos.filter(grupoVisivel).length, 'sv-grupos-n') + '</div>' +
      '    <div class="sv-grupos" id="sv-grupos"></div>' +
      '  </div>' +

      /* Camadas do mapa migradas para a toolbar flutuante. */

      '  <div class="sv-tabs">' +
      '    <button type="button" data-aba="equipes">Equipes <span class="sv-tn" id="sv-tab-equipes">0</span></button>' +
      '    <button type="button" data-aba="servicos">Serviços <span class="sv-tn" id="sv-tab-servicos">0</span></button>' +
      '    <button type="button" data-aba="extras">Extras <span class="sv-tn" id="sv-tab-extras">0</span></button>' +
      '    <button type="button" data-aba="arquivados">Arquivados <span class="sv-tn" id="sv-tab-arquivados">0</span></button>' +
      '  </div>' +

      '  <div class="sv-filters">' +
      '    <div class="sv-fbar">' +
      '      <button class="sv-fbtn" id="sv-eq-btn" type="button">Equipes <span class="sv-fb" id="sv-eq-badge">todas</span></button>' +
      '      <button class="sv-fbtn" id="sv-srv-btn" type="button">Serviços <span class="sv-fb" id="sv-srv-badge">todos</span></button>' +
      '      <div class="sv-pop" id="sv-eq-pop" hidden></div>' +
      '    </div>' +
      '  </div>' +

      '  <div class="sv-list" id="sv-list"></div>' +
      '</div>' +
      '<div class="sv-pop" id="sv-srv-pop" hidden></div>' +

      '<div class="sv-wb" id="sv-wb" hidden>' +
      '  <div class="sv-win-hdr solid" id="sv-wb-hdr" title="Arraste para mover a janela">' +
      '    <b><span id="sv-wb-modo">Novo lote</span> · <span id="sv-wb-n">0</span> serviço(s)</b><span class="sv-sp"></span>' +
      '    <button type="button" class="sv-btn-ghost" id="sv-wb-poolbtn" data-wb-pooltoggle aria-expanded="false" ' +
      'title="Mostrar os serviços ainda sem equipe"><span id="sv-wb-poolcaret">›</span> Sem equipe ' +
      '<span class="sv-tn" id="sv-wb-pooln">0</span></button>' +
      '    <button type="button" class="sv-btn-ghost" id="sv-wb-x" title="Fechar" aria-label="Fechar">' + ICON.close + '</button>' +
      '  </div>' +
      '  <div class="sv-wb-body">' +
      '    <div class="sv-wb-name"><label for="sv-wb-nome">Nome do lote</label>' +
      '      <input id="sv-wb-nome" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="Lote do dia">' +
      '    </div>' +
      '    <div class="sv-wb-ttl">Serviços no lote <span class="sv-hint">clique no número para fixar a âncora · otimize para numerar</span></div>' +
      '    <div class="sv-wb-list" id="sv-wb-sel"></div>' +
      '  </div>' +
      '  <div class="sv-wb-foot">' +
      '    <div class="sv-wb-msg" id="sv-wb-msg"></div>' +
      '    <div class="sv-wb-confirm" id="sv-wb-confirm" hidden>' +
      '      <span>Limpar as âncoras e a numeração da rota? Os serviços continuam no lote.</span>' +
      '      <span class="sv-sp"></span>' +
      '      <button type="button" class="sv-btn-sm danger" data-wb-clear-ok>Sim, limpar</button>' +
      '      <button type="button" class="sv-btn-sm" data-wb-clear-no>Cancelar</button>' +
      '    </div>' +
      '    <span class="sv-sp"></span>' +
      '    <button type="button" class="sv-btn-sm danger" data-wb-clear>Limpar</button>' +
      '    <button type="button" class="sv-btn-sm" data-wb-opt>Otimizar rota</button>' +
      '    <button type="button" class="sv-btn-sm primary" data-wb-save>Criar lote</button>' +
      '    <button type="button" class="sv-btn-sm" data-wb-cancel>Cancelar</button>' +
      '  </div>' +
      '  <aside class="sv-wb-drawer" id="sv-wb-drawer" hidden>' +
      '    <div class="sv-wb-search">' +
      '      <input id="sv-wb-busca" type="search" placeholder="UC, nota, documento ou rua" autocomplete="off" aria-label="Buscar serviço para o lote">' +
      '      <button type="button" class="sv-btn-sm primary" data-wb-busca-go>Buscar</button>' +
      '    </div>' +
      '    <div class="sv-wb-ttl" id="sv-wb-pool-ttl">Serviços sem equipe <span class="sv-hint">clique para incluir</span></div>' +
      '    <div class="sv-wb-list" id="sv-wb-pool"></div>' +
      '  </aside>' +
      '  <div class="sv-wb-resize" id="sv-wb-resize" title="Arraste para redimensionar" aria-label="Redimensionar janela"></div>' +
      '</div>' +

      '<div class="sv-laco-ask" id="sv-laco-ask" hidden>' +
      '  <div class="sv-laco-ask-box" role="dialog" aria-modal="true" aria-labelledby="sv-laco-ask-title">' +
      '    <b id="sv-laco-ask-title">Serviços já em lote</b>' +
      '    <p class="sv-laco-ask-txt" id="sv-laco-ask-txt"></p>' +
      '    <div class="sv-laco-ask-lotes" id="sv-laco-ask-lotes"></div>' +
      '    <div class="sv-laco-ask-acts">' +
      '      <button type="button" class="sv-btn-sm primary" data-laco-ask="todos" id="sv-laco-ask-todos">Adicionar todos</button>' +
      '      <button type="button" class="sv-btn-sm" data-laco-ask="ignorar" id="sv-laco-ask-ign">Ignorar já em lote</button>' +
      '      <button type="button" class="sv-btn-sm" data-laco-ask="cancelar">Cancelar</button>' +
      '    </div>' +
      '  </div>' +
      '</div>' +

      '<div class="sv-drawbar" id="sv-drawbar" hidden>' +
      '  <span class="sv-dotmode" id="sv-draw-dot"></span>' +
      '  <b id="sv-draw-title">Laço</b>' +
      '  <span class="sv-hint" id="sv-draw-hint"></span>' +
      '  <span class="sv-sp" style="flex:1"></span>' +
      '  <button class="sv-btn-sm primary" id="sv-draw-ok" type="button">Concluir</button>' +
      '  <button class="sv-btn-sm" id="sv-draw-cancel" type="button">Cancelar</button>' +
      '</div>' +

      '<button class="sv-fab" id="sv-fab" type="button">Vencendo <b id="sv-fab-n">0</b></button>' +
      '<div class="sv-notif-pop" id="sv-notif-pop" hidden></div>' +
      '<div class="sv-notif-pop sv-help-pop" id="sv-help-pop" hidden>' +
      '  <div class="sv-notif-hdr"><b>Ajuda · perguntas frequentes</b>' +
      '    <button type="button" class="sv-btn-ghost" data-help-close>Fechar</button></div>' +
      '  <div class="sv-tut-body">' +
      '    <div class="sv-tut-sec">Visão geral</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>O que o painel mostra?</summary>' +
      '        <p>Os serviços da regional <b>' + esc((state.regiao || lerRegiao()).nome) + '</b> com vencimento até o corte, separados por equipe. A lista é numerada pela <b>rota real</b> da equipe no Geomapas.</p></details>' +
      '      <details class="sv-tut-item"><summary>O que são os três números do topo?</summary>' +
      '        <p><b>Serviços no corte</b>, <b>Atrasados</b> e <b>Vencem hoje</b>. Clique em qualquer um deles para filtrar a lista e o mapa.</p></details>' +
      '      <details class="sv-tut-item"><summary>O que significa "Até a data"?</summary>' +
      '        <p>Mostra os serviços com vencimento até o dia escolhido, inclusive. Clique em <b>Alterar</b> para trocar o dia (até 35 dias à frente).</p></details>' +
      '    </div>' +
      '    <div class="sv-tut-sec">Filtros</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>Como filtrar por equipe?</summary>' +
      '        <p>Clique em <b>Equipes</b> e marque as desejadas. <b>Todas</b> marca todas (clicar de novo zera). A equipe marcada aparece mesmo sem serviço no dia.</p></details>' +
      '      <details class="sv-tut-item"><summary>Como filtrar por tipo de serviço?</summary>' +
      '        <p>Clique em <b>Serviços</b> e marque/desmarque os tipos. Desmarcar tudo deixa a lista e o mapa vazios.</p></details>' +
      '      <details class="sv-tut-item"><summary>O que é Norte/Sul?</summary>' +
      '        <p>O botão de <b>Divisão</b> (na barra ao lado) desenha a linha que separa as regiões. Use as abas <b>Todas / Norte / Sul</b> no painel para filtrar.</p></details>' +
      '    </div>' +
      '    <div class="sv-tut-sec">Lotes</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>O que é um lote?</summary>' +
      '        <p>Um grupo de serviços <b>sem equipe</b> organizados numa rota própria. O lote mantém a própria numeração.</p></details>' +
      '      <details class="sv-tut-item"><summary>Como criar um lote?</summary>' +
      '        <p>Clique em <b>Novo lote</b> ou use o <b>Laço</b> no mapa para selecionar serviços. Dê um nome, ordene e clique em <b>Criar lote</b>.</p></details>' +
      '      <details class="sv-tut-item"><summary>Como editar, mover e redimensionar a janela?</summary>' +
      '        <p>Abra o lote e clique em <b>Editar</b>. Arraste a <b>barra do topo</b> para mover a janela e o <b>canto inferior direito</b> para redimensionar.</p></details>' +
      '      <details class="sv-tut-item"><summary>O que é "Sem equipe" e a âncora?</summary>' +
      '        <p>A gaveta <b>Sem equipe</b> lista os serviços ainda sem equipe. O número ao lado de cada serviço é a ordem na rota; clique nele para <b>fixar a âncora</b>.</p></details>' +
      '      <details class="sv-tut-item"><summary>O que é o Laço?</summary>' +
      '        <p>Desenhe um polígono no mapa (botão de <b>Laço</b> na barra) para selecionar vários serviços de uma vez e montar o lote.</p></details>' +
      '    </div>' +
      '    <div class="sv-tut-sec">Mapa</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>Para que serve a barra de ferramentas?</summary>' +
      '        <p>Fica ao lado do painel: <b>Divisão</b> Norte/Sul, <b>Laço</b>, <b>Grupo</b> e as opções de esconder marcadores originais e ocultar serviços já despachados.</p></details>' +
      '      <details class="sv-tut-item"><summary>O mapa não mostra os marcadores originais?</summary>' +
      '        <p>Ligue ou desligue <b>Esconder originais</b> na barra de ferramentas.</p></details>' +
      '    </div>' +
      '    <div class="sv-tut-sec">Serviços</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>Como arquivar e restaurar?</summary>' +
      '        <p>Clique na lixeira na linha do serviço. Ele vai para a aba <b>Arquivados</b> e pode ser restaurado.</p></details>' +
      '      <details class="sv-tut-item"><summary>O que são Extras?</summary>' +
      '        <p>Serviços incluídos manualmente (pela busca ou pelo detalhe) que ficam no painel mesmo fora do corte.</p></details>' +
      '      <details class="sv-tut-item"><summary>Como buscar um serviço?</summary>' +
      '        <p>Clique na <b>lupa</b> no cabeçalho e digite UC, nota, documento ou rua. Clique no resultado para localizar no mapa.</p></details>' +
      '      <details class="sv-tut-item"><summary>Serviço fora do corte aparece?</summary>' +
      '        <p>Não por padrão. Aumente a data em <b>Até a data</b> ou use <b>Mostrar a vencer</b> no detalhe da equipe.</p></details>' +
      '    </div>' +
      '    <div class="sv-tut-sec">Notificações</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>O que o sino avisa?</summary>' +
      '        <p>Criação de lotes, serviços que foram para uma equipe (com o <b>nome da equipe</b>), avisos do sistema e erros.</p></details>' +
      '      <details class="sv-tut-item"><summary>Como escolher o que notificar?</summary>' +
      '        <p>Abra o sino e clique na <b>engrenagem</b>; ligue ou desligue cada categoria.</p></details>' +
      '    </div>' +
      '    <div class="sv-tut-sec">Painel</div>' +
      '    <div class="sv-tutorial">' +
      '      <details class="sv-tut-item"><summary>Como fechar e reabrir?</summary>' +
      '        <p>Clique no <b>×</b> no cabeçalho. Para reabrir, recarregue a página (F5).</p></details>' +
      '    </div>' +
      '  </div>' +
      '</div>' +
      '<button class="sv-fab sv-fab-notif" id="sv-notif-fab" type="button" title="Notificações" aria-label="Notificações">' +
      ICON.bell + '<span class="sv-notif-n" id="sv-notif-n2" hidden>0</span></button>' +
      '<button class="sv-fab sv-fab-help" id="sv-help-fab" type="button" title="Tutorial e perguntas frequentes" aria-label="Ajuda">?</button>' +
      '<div class="sv-tools-fab" id="sv-tools-fab">' +
      '  <button type="button" class="sv-tool-fab" id="sv-zona-def" title="Divisão Norte / Sul">' + ICON.divide + '</button>' +
      '  <button type="button" class="sv-tool-fab" id="sv-laco" title="Laço de seleção">' + ICON.lasso + '</button>' +
      '  <button type="button" class="sv-tool-fab" id="sv-grupo-def" title="Grupo de separação">' + ICON.group + '</button>' +
      '  <label class="sv-tool-fab sv-tool-toggle" title="Esconder marcadores originais">' +
      '    <input type="checkbox" id="sv-ocultar"><span class="sv-switch"></span></label>' +
      '  <label class="sv-tool-fab sv-tool-toggle" title="Ocultar serviços já despachados">' +
      '    <input type="checkbox" id="sv-ocultar-desp"><span class="sv-switch"></span></label>' +
      '</div>' +
      '<div class="sv-toasts" id="sv-toasts" aria-live="polite" aria-relevant="additions"></div>';

    state.ui = {
      host: host, shadow: shadow,
      panel: shadow.getElementById('sv-panel'),
      alca: shadow.getElementById('sv-resize'),
      status: shadow.getElementById('sv-status'),
      prog: shadow.getElementById('sv-prog'),
      toasts: shadow.getElementById('sv-toasts'),
      kpis: shadow.getElementById('sv-kpis'),
      list: shadow.getElementById('sv-list'),
      fab: shadow.getElementById('sv-fab'),
      fabN: shadow.getElementById('sv-fab-n'),
      notifFab: shadow.getElementById('sv-notif-fab'),
      notifN2: shadow.getElementById('sv-notif-n2'),
      helpFab: shadow.getElementById('sv-help-fab'),
      toolsFab: shadow.getElementById('sv-tools-fab'),
      stamp: shadow.getElementById('sv-stamp'),
      cidadesBtn: shadow.getElementById('sv-cidades'),
      cidadesPop: shadow.getElementById('sv-cid-pop'),
      cidadesN: shadow.getElementById('sv-cid-n'),
      eyebrow: shadow.getElementById('sv-eyebrow'),
      ttl: shadow.getElementById('sv-ttl'),
      notifBtn: shadow.getElementById('sv-notif-fab'),
      notifN: shadow.getElementById('sv-notif-n2'),
      notifPop: shadow.getElementById('sv-notif-pop'),
      helpPop: shadow.getElementById('sv-help-pop'),
      buscaBtn: shadow.getElementById('sv-busca'),
      buscaPop: shadow.getElementById('sv-busca-pop'),
      buscaInput: shadow.getElementById('sv-busca-input'),
      buscaGo: shadow.getElementById('sv-busca-go'),
      buscaRes: shadow.getElementById('sv-busca-res'),
      dateFilter: shadow.getElementById('sv-date-filter'),
      dateVal: shadow.getElementById('sv-date-val'),
      datePop: shadow.getElementById('sv-date-pop'),
      regraDia: shadow.getElementById('sv-regra-dia'),
      lacoBtn: shadow.getElementById('sv-laco'),
      zonaBtn: shadow.getElementById('sv-zona-def'),
      zonaWrap: shadow.querySelector('.sv-region'),
      zonaLimpar: shadow.getElementById('sv-zona-limpar'),
      zonaEditar: shadow.getElementById('sv-zona-editar'),
      grupoBtn: shadow.getElementById('sv-grupo-def'),
      grupoWrap: shadow.getElementById('sv-grupos'),
      grupoSec: shadow.getElementById('sv-sec-grupos'),
      grupoN: shadow.getElementById('sv-grupos-n'),
      regionBar: shadow.getElementById('sv-region-bar'),
      rcTodas: shadow.getElementById('sv-rc-todas'),
      rcNorte: shadow.getElementById('sv-rc-norte'),
      rcSul: shadow.getElementById('sv-rc-sul'),
      ocultar: shadow.getElementById('sv-ocultar'),
      ocultarDesp: shadow.getElementById('sv-ocultar-desp'),
      eqBtn: shadow.getElementById('sv-eq-btn'),
      eqBadge: shadow.getElementById('sv-eq-badge'),
      eqPop: shadow.getElementById('sv-eq-pop'),
      srvBtn: shadow.getElementById('sv-srv-btn'),
      srvBadge: shadow.getElementById('sv-srv-badge'),
      srvPop: shadow.getElementById('sv-srv-pop'),
      drawbar: shadow.getElementById('sv-drawbar'),
      drawTitle: shadow.getElementById('sv-draw-title'),
      drawHint: shadow.getElementById('sv-draw-hint'),
      drawDot: shadow.getElementById('sv-draw-dot'),
      drawOk: shadow.getElementById('sv-draw-ok'),
      drawCancel: shadow.getElementById('sv-draw-cancel'),
      wb: shadow.getElementById('sv-wb'),
      wbHdr: shadow.getElementById('sv-wb-hdr'),
      wbPool: shadow.getElementById('sv-wb-pool'),
      wbPoolWrap: shadow.getElementById('sv-wb-drawer'),
      wbPoolBtn: shadow.getElementById('sv-wb-poolbtn'),
      wbPoolN: shadow.getElementById('sv-wb-pooln'),
      wbPoolCaret: shadow.getElementById('sv-wb-poolcaret'),
      wbPoolTtl: shadow.getElementById('sv-wb-pool-ttl'),
      wbBusca: shadow.getElementById('sv-wb-busca'),
      wbSel: shadow.getElementById('sv-wb-sel'),
      wbN: shadow.getElementById('sv-wb-n'),
      wbModo: shadow.getElementById('sv-wb-modo'),
      wbSave: shadow.querySelector('[data-wb-save]'),
      wbNome: shadow.getElementById('sv-wb-nome'),
      wbMsg: shadow.getElementById('sv-wb-msg'),
      wbConfirm: shadow.getElementById('sv-wb-confirm'),
      lacoAsk: shadow.getElementById('sv-laco-ask'),
      lacoAskTxt: shadow.getElementById('sv-laco-ask-txt'),
      lacoAskLotes: shadow.getElementById('sv-laco-ask-lotes'),
      lacoAskTodos: shadow.getElementById('sv-laco-ask-todos'),
      lacoAskIgn: shadow.getElementById('sv-laco-ask-ign')
    };

    aplicarLargura(state.largura, false);
    posicionarAlca();

    // ---- Cabecalho ----
    shadow.getElementById('sv-refresh').onclick = () => atualizarTudo();
    shadow.getElementById('sv-close').onclick = () => fecharPainel();
    if (state.ui.cidadesBtn) state.ui.cidadesBtn.onclick = (ev) => {
      ev.stopPropagation();
      const abrir = state.ui.cidadesPop.hidden;
      fecharPops();
      if (abrir) renderCidadesPop();
      state.ui.cidadesPop.hidden = !abrir;
    };
    if (state.ui.cidadesPop) {
      state.ui.cidadesPop.addEventListener('change', (ev) => {
        const inp = ev.target;
        if (!inp || !inp.matches || !inp.matches('input[data-cid]')) return;
        const nome = inp.getAttribute('data-cid');
        if (inp.checked) state.cidadesSel.add(nome); else state.cidadesSel.delete(nome);
        salvarCidadesSel();
        atualizarBadgeCidades();
        renderTally();
        renderLista();
        desenharMapa();
      });
      state.ui.cidadesPop.addEventListener('click', (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest('[data-cid-acao]') : null;
        if (!btn) return;
        const acao = btn.getAttribute('data-cid-acao');
        if (acao === 'todas') state.cidadesSel = new Set(state.cidades.map((c) => c.nome));
        if (acao === 'nenhuma') state.cidadesSel = new Set();
        salvarCidadesSel();
        renderCidadesPop();
        renderTally();
        renderLista();
        desenharMapa();
      });
    }
    state.ui.fab.onclick = () => abrirPainel();

    // Troca de regional no proprio Geomapas: recarrega a lista com a nova
    // regional e as cidades dela. Delegado no document porque o app pode
    // recriar o select ao trocar de regional.
    if (!document.__svRegBound) {
      document.__svRegBound = true;
      document.addEventListener('change', (ev) => {
        const t = ev.target;
        if (t && (t.id === 'regional' || t.id === 'centroTrabalho')) atualizarTudo();
      });
    }

    state.ui.buscaBtn.onclick = (ev) => { ev.stopPropagation(); abrirBusca(); };
    if (state.ui.helpFab) state.ui.helpFab.onclick = (ev) => {
      ev.stopPropagation();
      const abrir = state.ui.helpPop.hidden;
      fecharPops();
      state.ui.helpPop.hidden = !abrir;
    };
    if (state.ui.helpPop) state.ui.helpPop.addEventListener('click', (ev) => {
      const t = ev.target;
      if (t && t.closest && t.closest('[data-help-close]')) fecharPops();
    });
    state.ui.buscaGo.onclick = () => executarBusca(state.ui.buscaInput.value);
    state.ui.buscaInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); executarBusca(state.ui.buscaInput.value); }
    });
    state.ui.buscaRes.addEventListener('click', (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-busca-doc]') : null;
      if (b) abrirItemBusca(b.getAttribute('data-busca-doc'));
    });

    state.ui.notifBtn.onclick = (ev) => {
      ev.stopPropagation();
      const abrir = state.ui.notifPop.hidden;
      fecharPops();
      state.ui.notifPop.hidden = !abrir;
      if (!state.ui.notifPop.hidden) marcarNotificacoesLidas();
    };
    state.ui.notifPop.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest('[data-notif-close]')) return fecharNotif();
      if (t.closest('[data-notif-clear]')) return limparNotificacoes();
      if (t.closest('[data-notif-cfg]')) {
        state.notifCfgAberto = !state.notifCfgAberto;
        return renderNotif();
      }
    });
    state.ui.notifPop.addEventListener('change', (ev) => {
      const t = ev.target;
      if (!t || !t.getAttribute) return;
      if (t.matches && t.matches('[data-alerta-on]')) {
        state.alertaRlnr.on = !!t.checked;
        salvarAlertaRlnr();
        renderNotif();
        aplicarAlertaRlnr();
        flashStatus(state.alertaRlnr.on
          ? 'Religações piscando'
          : 'Religações apenas com o anel vermelho');
        return;
      }
      const cat = t.getAttribute('data-notif-cat');
      if (!cat) return;
      if (!state.notifCfg) state.notifCfg = Object.assign({}, NOTIF_CATS_PADRAO);
      state.notifCfg[cat] = !!t.checked;
      salvarNotifCfg();
      flashStatus((t.checked ? 'Notificações ligadas: ' : 'Notificações desligadas: ') +
        ((NOTIF_CATS.find((c) => c.id === cat) || {}).nome || cat));
    });
    // Slider duplo do pisca: os dois poleiros se encostam mas não se cruzam.
    state.ui.notifPop.addEventListener('input', (ev) => {
      const t = ev.target;
      const chave = t && t.getAttribute ? t.getAttribute('data-alerta-ms') : null;
      if (chave !== 'rapido' && chave !== 'lento') return;
      const a = state.alertaRlnr;
      const v = Math.max(CONFIG.alertaRlnrMsPiso,
        Math.min(CONFIG.alertaRlnrMsTeto, Math.round(Number(t.value) || 0)));
      if (chave === 'rapido') a.rapido = Math.min(v, a.lento);
      else a.lento = Math.max(v, a.rapido);
      renderAlertaControles();
      salvarAlertaRlnr();
      atualizarPiscaLista();
      if (state.alertaTimer) { clearTimeout(state.alertaTimer); state.alertaTimer = null; agendarPiscaMapa(); }
    });

    // ---- Filtro de data ----
    const abrirData = () => {
      const abrir = state.ui.datePop.hidden;
      state.ui.datePop.hidden = !abrir;
      if (abrir) {
        state.ui.regraDia.value = isoDia(new Date(state.dataCorte));
        state.ui.regraDia.max = isoDia(limiteDataFutura());
        // Abre direto o calendario nativo para escolher o dia, em vez de
        // deixar o usuario digitando dia/mes no campo de texto.
        try { state.ui.regraDia.focus(); } catch (e) { /* ignore */ }
        try {
          if (typeof state.ui.regraDia.showPicker === 'function') state.ui.regraDia.showPicker();
        } catch (e) { /* o navegador pode exigir gesto do usuario */ }
      }
    };
    state.ui.dateFilter.onclick = abrirData;
    state.ui.dateFilter.onkeydown = (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrirData(); }
    };
    shadow.getElementById('sv-date-open').onclick = (ev) => { ev.stopPropagation(); abrirData(); };
    // Sem botoes "Hoje"/"Aplicar": basta escolher um dia no calendario para
    // aplicar a data do corte e fechar o seletor.
    state.ui.regraDia.onchange = () => {
      const v = state.ui.regraDia.value;
      if (!v) return;
      aplicarRegra(v);
      state.ui.datePop.hidden = true;
    };

    // ---- Ferramentas ----
    state.ui.lacoBtn.onclick = () => iniciarLaco();
    state.ui.zonaBtn.onclick = () => alternarZona();
    state.ui.zonaLimpar.onclick = () => limparZona();
    if (state.ui.zonaEditar) state.ui.zonaEditar.onclick = () => iniciarEdicaoTraco('zona', null);
    if (state.ui.grupoBtn) state.ui.grupoBtn.onclick = () => alternarGrupo(null);
    state.ui.zonaWrap.querySelectorAll('[data-zona]').forEach((b) => {
      b.onclick = () => {
        const z = b.getAttribute('data-zona') || '';
        if (z && state.zonas.length < 2) {
          flashStatus('Desenhe a divisão primeiro (botão de divisão)');
          return;
        }
        state.zonaSel = z;
        sincronizarChips();
        aplicarFiltros();
      };
    });
    if (state.ui.grupoWrap) {
      state.ui.grupoWrap.addEventListener('click', (ev) => {
        const t = ev.target;
        if (!t || !t.closest) return;
        const rn = t.closest('[data-grupo-renomear]');
        if (rn) return renomearGrupo(rn.getAttribute('data-grupo-renomear'));
        const mv = t.closest('[data-grupo-move]');
        if (mv) return iniciarEdicaoTraco('grupo', mv.getAttribute('data-grupo-move'));
        const ed = t.closest('[data-grupo-edit]');
        if (ed) return alternarGrupo(ed.getAttribute('data-grupo-edit'));
        const sp = t.closest('[data-grupo-sep]');
        if (sp) return separarGrupo(sp.getAttribute('data-grupo-sep'));
        const dl = t.closest('[data-grupo-del]');
        if (dl) return excluirGrupo(dl.getAttribute('data-grupo-del'));
        const row = t.closest('[data-grupo]');
        if (row) alternarVistaGrupo(row.getAttribute('data-grupo'));
      });
    }
    // Gavetas: clicar no nome abre/fecha a seção e a escolha fica salva.
    state.ui.panel.addEventListener('click', (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-foldbtn]') : null;
      if (b) alternarDobra(b.getAttribute('data-foldbtn'));
    });
    state.ui.drawOk.onclick = () => {
      if (state.lacoAtivo) finalizarLaco();
      else if (state.zonaAtiva) finalizarZona();
      else if (state.tracoEdit) finalizarEdicaoTraco(false);
    };
    state.ui.drawCancel.onclick = () => {
      if (state.lacoAtivo) cancelarLaco();
      else if (state.zonaAtiva) cancelarZona();
      else if (state.tracoEdit) finalizarEdicaoTraco(true);
      else if (state.grupoAtivo) cancelarGrupo();
    };

    state.ui.ocultar.onchange = () => {
      state.ocultarOriginais = state.ui.ocultar.checked;
      sincronizarChips();
      aplicarModo();
      flashStatus(state.ocultarOriginais ? 'Marcadores originais ocultos' : 'Marcadores originais visíveis');
    };

    state.ui.ocultarDesp.onchange = () => {
      state.ocultarDespachados = state.ui.ocultarDesp.checked;
      salvarOcultarDespachados();
      sincronizarChips();
      renderTally();
      renderLista();
      desenharMapa();
      flashStatus(state.ocultarDespachados ? 'Serviços já despachados ocultos' : 'Serviços já despachados visíveis');
    };

    // ---- Abas ----
    shadow.querySelectorAll('[data-aba]').forEach((b) => {
      b.onclick = () => {
        if (state.ui.panel) state.scrollAbas[state.aba] = state.ui.panel.scrollTop;
        state.aba = b.getAttribute('data-aba') || 'equipes';
        if (state.aba !== 'servicos') state.equipeAberta = null;
        fecharPops();
        renderLista({ semScroll: true });
        desenharMapa();
        const alvo = state.scrollAbas[state.aba] || 0;
        requestAnimationFrame(() => {
          if (!state.ui || !state.ui.panel) return;
          state.ui.panel.scrollTop = Math.min(alvo, state.ui.panel.scrollHeight - state.ui.panel.clientHeight);
        });
      };
    });

    // ---- KPIs ----
    state.ui.kpis.addEventListener('click', (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-kpi]') : null;
      if (!b) return;
      const k = b.getAttribute('data-kpi');
      if (k === 'total') { state.soAtrasadas = false; state.soHoje = false; }
      else if (k === 'atras') { state.soAtrasadas = !state.soAtrasadas; if (state.soAtrasadas) state.soHoje = false; }
      else if (k === 'hoje') { state.soHoje = !state.soHoje; if (state.soHoje) state.soAtrasadas = false; }
      sincronizarChips();
      renderTally();
      renderLista();
      desenharMapa();
    });

    // ---- Filtros ----
    state.ui.eqBtn.onclick = () => {
      const abrir = state.ui.eqPop.hidden;
      fecharPops();
      state.ui.eqPop.hidden = !abrir;
      if (!state.ui.eqPop.hidden) requestAnimationFrame(posicionarEqPop);
    };
    state.ui.srvBtn.onclick = () => {
      const abrir = state.ui.srvPop.hidden;
      fecharPops();
      state.ui.srvPop.hidden = !abrir;
      if (!state.ui.srvPop.hidden) requestAnimationFrame(posicionarSrvPop);
    };
    state.ui.eqPop.addEventListener('change', (ev) => {
      const inp = ev.target;
      if (!inp || !inp.getAttribute || !inp.hasAttribute('data-eqopt')) return;
      if (inp.checked) state.eqSel.add(inp.value);
      else state.eqSel.delete(inp.value);
      aplicarFiltros();
    });
    state.ui.srvPop.addEventListener('change', (ev) => {
      const inp = ev.target;
      if (!inp || !inp.getAttribute) return;
      if (inp.hasAttribute('data-srvvisgrp') || inp.hasAttribute('data-srvvis')) {
        editarVisibilidadeSrv(inp);
        return;
      }
      const ehGrupo = inp.hasAttribute('data-srvgrp');
      const ehItem = inp.hasAttribute('data-srvopt');
      if (!ehGrupo && !ehItem) return;
      const todos = Array.from(state.ui.srvPop.querySelectorAll('input[data-srvopt]')).map((i) => i.value);
      const sel = new Set(state.srvSel.size ? state.srvSel : (state.srvNenhum ? [] : todos));
      if (ehGrupo) {
        const gi = inp.getAttribute('data-srvgrp');
        const alvos = Array.from(state.ui.srvPop.querySelectorAll(
          'input[data-srvopt][data-srvgrp-item="' + gi + '"]'
        )).map((i) => i.value);
        alvos.forEach((cod) => {
          if (inp.checked) sel.add(cod);
          else sel.delete(cod);
        });
      } else if (inp.checked) {
        sel.add(inp.value);
      } else {
        sel.delete(inp.value);
      }
      state.srvSel.clear();
      state.srvNenhum = sel.size === 0;
      if (sel.size > 0 && sel.size < todos.length) sel.forEach((cod) => state.srvSel.add(cod));
      sincronizarGruposSrv();
      aplicarFiltros();
    });
    state.ui.eqPop.addEventListener('click', (ev) => {
      if (ev.target && ev.target.hasAttribute && ev.target.hasAttribute('data-all-eq')) {
        // Alterna: marca todas as equipes; de novo, zera.
        const boxes = Array.from(state.ui.eqPop.querySelectorAll('input[data-eqopt]'));
        const marcadas = boxes.length > 0 && boxes.every((b) => state.eqSel.has(b.value));
        state.eqSel = marcadas ? new Set() : new Set(boxes.map((b) => b.value));
        preencherFiltros();
        requestAnimationFrame(posicionarEqPop);
        aplicarFiltros();
      }
    });
    state.ui.srvPop.addEventListener('click', (ev) => {
      const t = ev.target;
      if (t && t.hasAttribute && t.hasAttribute('data-edit-srv')) {
        state.srvEditMode = !state.srvEditMode;
        preencherFiltros();
        requestAnimationFrame(posicionarSrvPop);
        if (!state.srvEditMode) aplicarFiltros();
        return;
      }
      if (t && t.hasAttribute && t.hasAttribute('data-all-srv')) {
        state.srvSel.clear();
        state.srvNenhum = false;
        sincronizarGruposSrv();
        aplicarFiltros();
      }
    });

    // ---- Predefinicoes de equipes e servicos ----
    [state.ui.eqPop, state.ui.srvPop].forEach((pop) => {
      pop.addEventListener('click', (ev) => {
        const t = ev.target;
        if (!t || !t.closest) return;
        const eqEd = t.closest('[data-preset-eq]');
        if (eqEd && state.presetEdit) {
          ev.stopPropagation();
          if (eqEd.checked) state.presetEdit.sel.add(eqEd.value);
          else state.presetEdit.sel.delete(eqEd.value);
          return;
        }
        const saveEd = t.closest('[data-preset-save]');
        if (saveEd) { ev.stopPropagation(); salvarPresetEdit(); return; }
        const cancelEd = t.closest('[data-preset-cancel]');
        if (cancelEd) {
          ev.stopPropagation();
          state.presetEdit = null;
          preencherFiltros();
          return;
        }
        const novo = t.closest('[data-preset-new]');
        if (novo) { ev.stopPropagation(); criarPreset(novo.getAttribute('data-preset-new')); return; }
        const ed = t.closest('[data-preset-edit]');
        if (ed) { ev.stopPropagation(); editarPreset(ed.getAttribute('data-preset-edit'), Number(ed.getAttribute('data-i'))); return; }
        const del = t.closest('[data-preset-del]');
        if (del) { ev.stopPropagation(); removerPreset(del.getAttribute('data-preset-del'), Number(del.getAttribute('data-i'))); return; }
        // Clicar na propria predefinicao aplica o filtro (sem botao dedicado).
        const aplic = t.closest('[data-preset-apply]');
        if (aplic) { ev.stopPropagation(); aplicarPreset(aplic.getAttribute('data-preset-apply'), Number(aplic.getAttribute('data-i'))); }
      });
      pop.addEventListener('keydown', (ev) => {
        const t = ev.target;
        if (!t || !t.hasAttribute) return;
        if ((ev.key === 'Enter' || ev.key === ' ') && t.hasAttribute('data-preset-apply')) {
          ev.preventDefault();
          aplicarPreset(t.getAttribute('data-preset-apply'), Number(t.getAttribute('data-i')));
        }
      });
    });

    shadow.addEventListener('pointerdown', (ev) => {
      const t = ev.target;
      if (t && t.closest && (t.closest('.sv-pop') || t.closest('.sv-fbtn') || t.closest('.sv-wb') ||
        t.closest('.sv-notif-pop') || t.closest('.sv-fab-notif') ||
        t.closest('.sv-fab-help') || t.closest('.sv-tools-fab') || t.closest('.sv-tool-fab') ||
        t.closest('.sv-busca-pop') || t.closest('.sv-busca-btn') ||
        t.closest('.sv-date-pop') || t.closest('.sv-date-filter'))) return;
      fecharPops();
      fecharNotif();
    });

    // ---- Aviso do laco (servicos ja em outro lote) ----
    state.ui.lacoAsk.addEventListener('click', (ev) => {
      const box = ev.target && ev.target.closest ? ev.target.closest('[data-laco-ask]') : null;
      if (box) {
        ev.stopPropagation();
        responderLacoEmLote(box.getAttribute('data-laco-ask'));
        return;
      }
      if (ev.target === state.ui.lacoAsk) fecharPerguntaLaco();
    });

    // ---- Workbench ----
    state.ui.wb.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      // Qualquer outra acao no montador descarta a confirmacao inline pendente.
      if (!t.closest('.sv-wb-confirm') && !t.closest('[data-wb-clear]') &&
        state.ui.wbConfirm && !state.ui.wbConfirm.hidden) state.ui.wbConfirm.hidden = true;
      if (t.closest('#sv-wb-x') || t.closest('[data-wb-cancel]')) return fecharWorkbench();
      if (t.closest('[data-wb-pooltoggle]')) return alternarPoolWorkbench();
      if (t.closest('[data-wb-clear-ok]')) return limparRotaWorkbench();
      if (t.closest('[data-wb-clear-no]')) { state.ui.wbConfirm.hidden = true; return; }
      if (t.closest('[data-wb-clear]')) { state.ui.wbConfirm.hidden = false; return; }
      if (t.closest('[data-wb-save]')) return salvarWorkbench();
      if (t.closest('[data-wb-opt]')) return otimizarWorkbench();
      if (t.closest('[data-wb-busca-go]')) return buscarWorkbench();
      const pool = t.closest('[data-wb-pool]');
      if (pool) return adicionarAoLote(pool.getAttribute('data-wb-pool'));
      const seq = t.closest('[data-wb-seq]');
      if (seq) return aplicarAncoraDaBolinha(seq);
      const rm = t.closest('[data-wb-rm]');
      if (rm) return removerDoLote(rm.getAttribute('data-wb-rm'));
    });
    state.ui.wb.addEventListener('change', (ev) => {
      const inp = ev.target;
      if (!inp || !inp.hasAttribute || !inp.hasAttribute('data-wb-ord') || !state.selecaoLote) return;
      const doc = inp.getAttribute('data-wb-ord');
      const sel = state.selecaoLote;
      if (!sel.ordem) sel.ordem = {};
      const n = Number(inp.value);
      if (Number.isInteger(n) && n > 0) {
        moverServicoNoLote(doc, n);
      } else {
        delete sel.ordem[doc];
        renderWorkbench();
      }
    });
    state.ui.wb.addEventListener('input', (ev) => {
      const inp = ev.target;
      if (!inp) return;
      if (inp.id === 'sv-wb-busca') {
        if (!inp.value.trim() && state.wbBuscaTermo) limparBuscaWorkbench();
        return;
      }
      if (inp.id !== 'sv-wb-nome' || !state.selecaoLote) return;
      state.selecaoLote.nome = inp.value;
    });
    state.ui.wb.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target && ev.target.id === 'sv-wb-busca') {
        ev.preventDefault();
        buscarWorkbench();
      }
    });

    // ---- Lista (delegacao) ----
    state.ui.list.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;

      const mini = t.closest('[data-mini]');
      if (mini) {
        ev.stopPropagation();
        const acao = mini.getAttribute('data-mini');
        const doc = mini.getAttribute('data-doc');
        if (acao === 'arq') arquivarServico(doc);
        else if (acao === 'rest') restaurarServico(doc);
        else if (acao === 'rmextra') removerExtra(doc);
        return;
      }
      const visBtn = t.closest('[data-eq-vis]');
      if (visBtn) {
        ev.stopPropagation();
        const eqVis = visBtn.getAttribute('data-eq-vis');
        const ocultar = !state.eqOcultas.has(eqVis);
        if (ocultar) state.eqOcultas.add(eqVis);
        else state.eqOcultas.delete(eqVis);
        salvarEqOcultas();
        renderLista();
        desenharMapa();
        atualizarRotaLote();
        const nome = eqVis === 'sem' ? 'sem equipe' : 'equipe ' + eqVis;
        flashStatus('Serviços ' + nome + (ocultar ? ' ocultos no mapa' : ' visíveis no mapa'));
        return;
      }
      const loteVisBtn = t.closest('[data-lote-vis]');
      if (loteVisBtn) {
        ev.stopPropagation();
        const idVis = loteVisBtn.getAttribute('data-lote-vis');
        const ocultar = !state.lotesOcultos.has(idVis);
        if (ocultar) state.lotesOcultos.add(idVis);
        else state.lotesOcultos.delete(idVis);
        salvarLotesOcultos();
        renderLista();
        desenharMapa();
        atualizarRotaLote();
        flashStatus('Serviços do lote ' + (ocultar ? 'ocultos no mapa' : 'visíveis no mapa'));
        return;
      }
      const eqCard = t.closest('[data-equipe]');
      if (eqCard) {
        const eq = eqCard.getAttribute('data-equipe');
        state.equipeAberta = state.equipeAberta === eq ? null : eq;
        renderLista();
        desenharMapa();
        return;
      }
      const mvBtn = t.closest('[data-mostrar-vencer]');
      if (mvBtn) {
        state.mostrarAVencer = !state.mostrarAVencer;
        renderLista();
        desenharMapa();
        return;
      }
      const rcBtn = t.closest('[data-rota-completa]');
      if (rcBtn) {
        state.rotaCompleta = !state.rotaCompleta;
        renderLista();
        desenharMapa();
        return;
      }
      const fzBtn = t.closest('[data-fora-regiao]');
      if (fzBtn) {
        state.foraRegiao = !state.foraRegiao;
        renderLista();
        desenharMapa();
        return;
      }
      const lote = t.closest('[data-lote]');
      if (lote) {
        const acao = lote.getAttribute('data-lote');
        const id = lote.getAttribute('data-id');
        if (acao === 'open') abrirWorkbench(null, id);
        else if (acao === 'del') excluirLote(id);
        else if (acao === 'novo') abrirWorkbench([], null);
        else if (acao === 'ren') renomearLote(id);
        else if (acao === 'opt') otimizarLote(id);
        else if (acao === 'merge') mesclarLoteUI(id);
        return;
      }
      const loteCard = t.closest('[data-lotecard]');
      if (loteCard) { alternarRotaLote(loteCard.getAttribute('data-lotecard')); return; }
      const item = t.closest('[data-doc-item]');
      if (item) { selecionarServico(item.getAttribute('data-doc-item')); return; }

      const voltar = t.closest('[data-voltar]');
      if (voltar) {
        state.aba = voltar.getAttribute('data-voltar') || 'equipes';
        state.docDetalhe = null;
        renderLista();
        desenharMapa();
        return;
      }
      const act = t.closest('[data-act]');
      if (act) {
        const a = act.getAttribute('data-act');
        const doc = act.getAttribute('data-doc');
        if (a === 'centrar') { const s = state.porDoc.get(doc) || state.todosPorDoc.get(doc); if (s) centralizar(s); }
        else if (a === 'arq') arquivarServico(doc);
        else if (a === 'rest') restaurarServico(doc);
      }
    });

    const addExtra = async () => {
      const inp = shadow.getElementById('sv-extra-input');
      const btn = shadow.getElementById('sv-extra-btn');
      if (!inp) return;
      const t = inp.value.trim();
      if (!t) return;
      if (btn) btn.disabled = true;
      atualizarStatus('buscando serviço...');
      try {
        const item = await buscarExtra(t);
        if (!item) {
          toast('Nenhum serviço encontrado para "' + t + '".', { tipo: 'erro' });
        } else {
          await incluirExtra(item);
        }
        inp.value = '';
      } catch (e) {
        toast('Falha na busca: ' + (e && e.message ? e.message : e), { tipo: 'erro' });
      } finally {
        if (btn) btn.disabled = false;
        atualizarStatus('');
      }
    };
    state.ui.list.addEventListener('click', (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('#sv-extra-btn') : null;
      if (b) addExtra();
    });
    state.ui.list.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target && ev.target.id === 'sv-extra-input') addExtra();
    });

    instalarResize(shadow);
    instalarWorkbench(shadow);

    const reposicionarPops = () => {
      if (!state.ui) return;
      if (state.ui.srvPop && !state.ui.srvPop.hidden) posicionarSrvPop();
      if (state.ui.eqPop && !state.ui.eqPop.hidden) posicionarEqPop();
    };
    window.addEventListener('resize', () => {
      if (state.ui && state.ui.panel && !state.ui.panel.hidden) aplicarLargura(state.largura, false);
      posicionarAlca();
      reposicionarPops();
    });
    state.ui.panel.addEventListener('scroll', reposicionarPops, { passive: true });

    sincronizarRegra();
    sincronizarChips();
    renderNotif();
    renderWorkbench();
    renderTally();
    renderLista();
  }

  // ============================ REGRA ============================
  function aplicarRegra(valor) {
    if (!state.ui) return;
    let mudou = false;
    if (valor) {
      const d = parseBR(valor);
      if (d && !isNaN(d.getTime())) {
        const ts = Math.min(d.getTime(), limiteDataFutura().getTime());
        if (ts !== state.dataCorte) {
          state.dataCorte = ts;
          salvarRegraData();
          mudou = true;
        }
      }
    }
    sincronizarRegra();
    if (!mudou) return;
    fecharPopup();
    if (state.carregando) {
      flashStatus('Regra: ' + rotuloRegra());
      return;
    }
    montarServicos();
    preencherFiltros();
    desenharMapa();
    renderTally();
    renderLista();
    flashStatus('Regra: ' + rotuloRegra());
  }

  function sincronizarRegra() {
    if (!state.ui) return;
    state.ui.dateVal.textContent = fmtBR(new Date(state.dataCorte));
    state.ui.dateFilter.classList.add('on');
    if (state.ui.regraDia) {
      state.ui.regraDia.value = isoDia(new Date(state.dataCorte));
      state.ui.regraDia.max = isoDia(limiteDataFutura());
    }
  }

  // ============================ RENDER · KPI ============================
  function renderTally() {
    if (!state.ui) return;
    const c = contagens();
    const kpis = [
      { k: 'total', n: c.total, lbl: 'Serviços no corte', cls: '' },
      { k: 'atras', n: c.atras, lbl: 'Atrasados', cls: 'sv-late' },
      { k: 'hoje', n: c.hoje, lbl: 'Vencem hoje', cls: 'sv-today' }
    ];
    state.ui.kpis.innerHTML = kpis.map((x) => {
      const on = (x.k === 'atras' && state.soAtrasadas) || (x.k === 'hoje' && state.soHoje) ||
        (x.k === 'total' && !state.soAtrasadas && !state.soHoje);
      return '<button type="button" class="sv-kpi ' + x.cls + (on ? ' on' : '') + '" data-kpi="' + x.k + '" ' +
        'title="Clique para filtrar">' +
        '<span class="sv-n">' + x.n + '</span><span class="sv-k">' + x.lbl + '</span></button>';
    }).join('');

    if (state.ui.fabN) state.ui.fabN.textContent = String(c.total);
    const eqs = new Set(baseFiltrado().map((s) => s.equipe || 'sem'));
    const tEq = shadowEl('sv-tab-equipes');
    const tSv = shadowEl('sv-tab-servicos');
    if (tEq) tEq.textContent = String(eqs.size);
    if (tSv) tSv.textContent = String(c.total);
    const tEx = shadowEl('sv-tab-extras');
    const tAr = shadowEl('sv-tab-arquivados');
    if (tEx) tEx.textContent = String(state.extras.length);
    if (tAr) tAr.textContent = String(state.arquivados.length);
  }

  function renderCidadesPop() {
    if (!state.ui || !state.ui.cidadesPop) return;
    const cidades = state.cidades || [];
    state.ui.cidadesPop.innerHTML =
      '<div class="sv-cid-list">' +
      (cidades.length
        ? cidades.map((c) => '<label class="sv-cid-item"><input type="checkbox" data-cid="' +
            esc(c.nome) + '"' + (state.cidadesSel.has(c.nome) ? ' checked' : '') + '> ' + esc(c.nome) + '</label>').join('')
        : '<div class="sv-busca-vazio">Cidades indisponíveis</div>') +
      '</div>' +
      '<div class="sv-cid-acoes">' +
      '<button type="button" class="sv-btn-sm" data-cid-acao="todas">Todas</button>' +
      '<button type="button" class="sv-btn-sm" data-cid-acao="nenhuma">Nenhuma</button>' +
      '</div>';
    atualizarBadgeCidades();
  }

  function atualizarBadgeCidades() {
    if (!state.ui || !state.ui.cidadesN) return;
    const total = (state.cidades || []).length;
    const n = state.cidadesSel ? state.cidadesSel.size : 0;
    const oculto = !total || n === total;
    state.ui.cidadesN.hidden = oculto;
    state.ui.cidadesN.textContent = oculto ? '' : String(n);
  }

  function atualizarCabecalhoRegiao() {
    if (!state.ui) return;
    const r = state.regiao || lerRegiao();
    if (state.ui.eyebrow) state.ui.eyebrow.textContent = 'SIMO · ' + r.nome;
    if (state.ui.ttl) state.ui.ttl.textContent = 'Vencendo · ' + r.nome;
  }

  function shadowEl(id) {
    return state.ui && state.ui.shadow ? state.ui.shadow.getElementById(id) : null;
  }

  // Barra fina no rodape do cabecalho: null esconde; 0..100 define o avanco.
  function progresso(pct) {
    if (!state.ui || !state.ui.prog) return;
    const bar = state.ui.prog;
    if (pct == null) {
      bar.hidden = true;
      bar.firstElementChild.style.width = '0';
      return;
    }
    bar.hidden = false;
    bar.firstElementChild.style.width = Math.round(Math.max(0, Math.min(100, pct))) + '%';
  }

  // ============================ RENDER · LISTA ============================
  function renderLista(op) {
    if (!state.ui) return;
    const lista = state.ui.list;
    const painel = state.ui.panel;
    const topo = painel && !(op && op.semScroll) ? painel.scrollTop : null;
    sincronizarChips();
    if (state.aba === 'detalhe') lista.innerHTML = htmlDetalhe();
    else if (state.aba === 'extras') lista.innerHTML = htmlExtras();
    else if (state.aba === 'arquivados') lista.innerHTML = htmlArquivados();
    else if (state.aba === 'servicos') lista.innerHTML = htmlServicos();
    else lista.innerHTML = htmlEquipes();
    if (painel && topo != null) {
      painel.scrollTop = Math.max(0, Math.min(topo, painel.scrollHeight - painel.clientHeight));
    }
    atualizarRotaLote();
    atualizarRotaEquipe();
  }

  function statusDe(s) {
    const hojeTs = hoje0().getTime();
    if (s.vencTs < hojeTs) return 'sv-late';
    if (s.vencTs === hojeTs) return 'sv-today';
    return 'sv-fut';
  }

  function rotuloStatus(s) {
    const st = statusDe(s);
    return st === 'sv-late' ? 'atrasado' : st === 'sv-today' ? 'hoje' : 'a vencer';
  }

  function linhaServico(s, op) {
    op = op || {};
    const cls = ['sv-item', statusDe(s)];
    if (s.extra) cls.push('sv-extra');
    if (op.somenteLeitura) cls.push('sv-read');
    if (op.foraCorte) cls.push('sv-fora-corte');
    const pisca = !op.foraCorte && alertaRlnr(s);
    if (pisca) cls.push('sv-alerta-rlnr');
    if (pisca && !state.alertaRlnr.on) cls.push('sv-alerta-estatico');
    const ordem = op.seq != null ? op.seq : '';
    return '<div class="' + cls.join(' ') + '" data-doc-item="' + esc(s.doc) + '"' +
      (pisca && state.alertaRlnr.on ? ' style="--sv-rlnr-ms:' + intervaloAlertaRlnr(s) + 'ms"' : '') +
      ' title="Clique para localizar no mapa">' +
      '<div class="sv-ord">' + (ordem ? ordem : '') + '</div>' +
      '<div class="sv-date"><b>' + (ehReligacao(s) ? prazoTxt(s, false) : fmtCurto(s.venc)) + '</b>' + (op.foraCorte ? 'fora do corte' : (s.foraRegiao ? 'outra região' : rotuloStatus(s))) + '</div>' +
      '<div class="sv-main">' +
      '  <div class="sv-l1"><span class="sv-tag">' + esc(s.srv) + '</span>' +
      '<span class="sv-eq" style="color:' + corEquipe(s.equipe) + '">' + (s.equipe ? esc(s.equipe) : 'sem equipe') + '</span>' +
      '<span class="sv-doc">doc ' + esc(s.doc) + '</span></div>' +
      '  <div class="sv-addr">' + esc(s.rua) + (s.bairro ? ' — ' + esc(s.bairro) : '') + '</div>' +
      '  <div class="sv-meta">UC ' + esc(s.uc) + (s.protocolo ? ' · nota ' + esc(s.protocolo) : '') +
      (s.rotaRank != null ? ' · rota ' + s.rotaRank : '') + '</div>' +
      '</div>' +
      '<div class="sv-rowacts">' +
      (op.semAcoes || op.foraCorte ? '' :
        (op.arquivado
          ? '<button class="sv-mini safe" data-mini="rest" data-doc="' + esc(s.doc) + '" title="Restaurar serviço">' + ICON.undo + '</button>'
          : '<button class="sv-mini danger" data-mini="arq" data-doc="' + esc(s.doc) + '" title="Arquivar (ocultar) serviço">' + ICON.trash + '</button>')) +
      '</div></div>';
  }

  // Servicos da rota real fora do corte. Vem de todosPorDoc (que guarda todas
  // as ocorrencias, ate as anteriores ao corte), ignora data e tipo de servico.
  function servicosForaCorte(eq, vistos) {
    if (eq === 'sem') return [];
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    const extras = new Set(state.extras);
    const out = [];
    state.todosPorDoc.forEach((raw, doc) => {
      if (vistos.has(doc) || arquivados.has(doc)) return;
      if (!temRotaReal(raw) || (raw.equipe || 'sem') !== eq) return;
      if (state.ocultarDespachados && raw.equipe) return;
      if (state.zonaSel && !state.foraRegiao && zonaDoPonto(raw.lon, raw.lat) !== state.zonaSel) return;
      if (!passaCidade(raw)) return;
      if (!Number.isFinite(raw.lon) || !Number.isFinite(raw.lat)) return;
      out.push({ ...comRegra(raw), foraCorte: true, extra: extras.has(doc) });
      vistos.add(doc);
    });
    return out;
  }

  // Quantos servicos desta equipe a divisao Sul/Norte esta escondendo. Alimenta
  // o botao "Fora da regiao" do detalhe da equipe.
  function contarForaRegiao(eq) {
    if (!state.zonaSel || eq === 'sem') return 0;
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    let n = 0;
    state.todosPorDoc.forEach((raw, doc) => {
      if (arquivados.has(doc)) return;
      if ((raw.equipe || 'sem') !== eq) return;
      if (state.ocultarDespachados && raw.equipe) return;
      const z = zonaDoPonto(raw.lon, raw.lat);
      if (z && z !== state.zonaSel) n += 1;
    });
    return n;
  }

  // Servicos de uma equipe para o detalhe: aplica os filtros vigentes e, quando
  // "mostrar a vencer" esta ligado, inclui tambem os futuros fora do corte.
  function servicosDaEquipe(eq) {
    const hojeTs = hoje0().getTime();
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    const extras = new Set(state.extras);
    const out = [];
    const vistos = new Set();
    const statusOk = (s) => {
      if (state.zonaSel && !state.foraRegiao && zonaDoPonto(s.lon, s.lat) !== state.zonaSel) return false;
      if (state.soAtrasadas && s.vencTs >= hojeTs) return false;
      if (state.soHoje && s.vencTs !== hojeTs) return false;
      return true;
    };
    state.servicos.forEach((s) => {
      if ((s.equipe || 'sem') !== eq) return;
      if (state.ocultarDespachados && s.equipe) return;
      if (!passaCidade(s)) return;
      if (!statusOk(s)) return;
      const fora = !!state.zonaSel && zonaDoPonto(s.lon, s.lat) !== state.zonaSel;
      out.push(fora ? { ...s, foraRegiao: true } : s);
      vistos.add(s.doc);
    });
    state.todosPorDoc.forEach((raw, doc) => {
      if (vistos.has(doc) || arquivados.has(doc)) return;
      if (state.ocultarDespachados && raw.equipe) return;
      if ((raw.equipe || 'sem') !== eq) return;
      if (!passaCidade(raw)) return;
      const fora = !!state.zonaSel && zonaDoPonto(raw.lon, raw.lat) !== state.zonaSel;
      if (state.zonaSel && !state.foraRegiao && fora) return;
      const s = comRegra(raw);
      if (s.vencTs <= hojeTs) return;
      // Fora do corte so vale para a rota real: futuro sem rank continua sendo
      // apenas "a vencer" (Mostrar a vencer), nunca rota completa.
      out.push({ ...s, extra: extras.has(doc), foraCorte: state.rotaCompleta && temRotaReal(raw), foraRegiao: fora || undefined });
      vistos.add(doc);
    });
    if (state.rotaCompleta) servicosForaCorte(eq, vistos).forEach((s) => out.push(s));
    out.sort((a, b) => {
      const ra = temRotaReal(a) ? a.rotaRank : null;
      const rb = temRotaReal(b) ? b.rotaRank : null;
      if (ra != null && rb != null) return ra - rb;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return a.vencTs - b.vencTs;
    });
    return out;
  }

  // Totais da rota real por equipe. Conta todos os documentos roteados
  // (inclusive fora do corte/futuros), independente dos filtros de data.
  function totaisRotaEquipes(hojeTs) {
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    const out = new Map();
    state.todosPorDoc.forEach((raw, doc) => {
      if (arquivados.has(doc) || !temRotaReal(raw)) return;
      if (!passaCidade(raw)) return;
      const eq = raw.equipe;
      let t = out.get(eq);
      if (!t) { t = { total: 0, vencidos: 0, religas: 0, hoje: 0 }; out.set(eq, t); }
      t.total += 1;
      if (raw.marcaTs < hojeTs) t.vencidos += 1;
      else if (raw.marcaTs === hojeTs) t.hoje += 1;
      if (ehReligacao(raw)) t.religas += 1;
    });
    return out;
  }

  function htmlEquipes() {
    const hojeTs = hoje0().getTime();
    const lista = servicosFiltrados();
    const porEq = new Map();
    lista.forEach((s) => {
      const eq = s.equipe || 'sem';
      if (!porEq.has(eq)) porEq.set(eq, []);
      porEq.get(eq).push(s);
    });

    if (!lista.length && !state.eqSel.size) {
      return '<div class="sv-empty"><b>Nenhum serviço no critério atual</b>' +
        '<span>Altere a data do corte, os filtros ou verifique se há serviços arquivados.</span></div>';
    }

    // Equipe marcada no filtro aparece mesmo sem serviço no corte: a pessoa
    // filtrou justamente para ver aquela equipe.
    const rotaEq = totaisRotaEquipes(hojeTs);
    const equipes = Array.from(new Set([...porEq.keys(), ...state.eqSel])).sort((a, b) => {
      if (a === 'sem') return 1;
      if (b === 'sem') return -1;
      return String(a).localeCompare(String(b), 'pt-BR', { numeric: true });
    });

    let html = '<div class="' + dobraClass('equipes') + '" data-fold="equipes">' +
      '<div class="sv-sec-h sticky">' + foldBtn('equipes', 'Equipes', equipes.length) + '</div>' +
      '<div class="sv-cards">';
    equipes.forEach((eq) => {
      // "Sem equipe" não tem rota: mantém a contagem dos serviços do grupo.
      const itens = porEq.get(eq) || [];
      const t = eq === 'sem'
        ? {
            total: itens.length,
            vencidos: itens.filter((s) => s.vencTs < hojeTs).length,
            religas: itens.filter(ehReligacao).length,
            hoje: itens.filter((s) => s.vencTs === hojeTs).length
          }
        : (rotaEq.get(eq) || { total: 0, vencidos: 0, religas: 0, hoje: 0 });
      const aberto = state.equipeAberta === eq;
      const oculta = state.eqOcultas.has(eq);
      html += '<div class="sv-card' + (aberto ? ' open' : '') + (oculta ? ' oculta' : '') + '" data-equipe="' + esc(eq) + '" ' +
        'title="' + (aberto ? 'Recolher' : 'Expandir') + ' a equipe">' +
        '<div class="sv-card-bar" style="background:' + corEquipe(eq) + '"></div>' +
        '<div class="sv-card-main">' +
        '  <div class="sv-card-name">' + (eq === 'sem' ? 'Sem equipe' : 'Equipe ' + esc(eq)) +
        '<span class="sv-card-n">' + t.total + '</span></div>' +
        '  <div class="sv-card-stats">' +
        (t.vencidos ? '<span class="sv-cd-late">' + t.vencidos + (t.vencidos > 1 ? ' vencidos' : ' vencido') + '</span>' : '') +
        (t.religas ? '<span class="sv-cd-rel">' + t.religas + (t.religas > 1 ? ' religas' : ' religa') + '</span>' : '') +
        (t.hoje ? '<span class="sv-cd-today">' + t.hoje + ' vence hoje</span>' : '') +
        (oculta ? '<span class="sv-cd-mut">oculto no mapa</span>' : '') +
        '  </div>' +
        '</div>' +
        '<button type="button" class="sv-card-eye' + (oculta ? ' off' : '') + '" data-eq-vis="' + esc(eq) + '" ' +
        'title="' + (oculta ? 'Mostrar' : 'Ocultar') + ' os serviços desta equipe no mapa" ' +
        'aria-label="' + (oculta ? 'Mostrar' : 'Ocultar') + ' serviços da equipe no mapa" aria-pressed="' + (!oculta) + '">' +
        (oculta ? ICON.eyeOff : ICON.eye) + '</button>' +
        '<div class="sv-card-go">' + ICON.chev + '</div></div>';
      if (!aberto) return;
      const todos = servicosDaEquipe(eq);
      const futuros = todos.filter((s) => s.vencTs > hojeTs && !ehReligacao(s) && !s.foraCorte && !s.extra && !s.foraRegiao);
      const visiveis = state.mostrarAVencer ? todos
        : todos.filter((s) => s.vencTs <= hojeTs || ehReligacao(s) || s.foraCorte || s.extra || s.foraRegiao);
      const foraN = state.rotaCompleta
        ? visiveis.filter((s) => s.foraCorte).length
        : servicosForaCorte(eq, new Set(visiveis.map((s) => s.doc))).length;
      const foraRegN = contarForaRegiao(eq);
      const numeros = numerarServicosRota(visiveis);
      html += '<div class="sv-detail-wrap">' +
        '<div class="sv-eqacts">' +
        (futuros.length
          ? '<button type="button" class="sv-rbtn" data-mostrar-vencer>' +
            (state.mostrarAVencer ? 'Ocultar a vencer' : 'Mostrar a vencer (' + futuros.length + ')') + '</button>'
          : '') +
        ((foraN || state.rotaCompleta)
          ? '<button type="button" class="sv-rbtn" data-rota-completa>' +
            (state.rotaCompleta ? 'Ocultar rota completa' : 'Rota completa (' + foraN + ')') + '</button>'
          : '') +
        ((foraRegN || state.foraRegiao)
          ? '<button type="button" class="sv-rbtn" data-fora-regiao>' +
            (state.foraRegiao ? 'Ocultar fora da região' : 'Fora da região: ' + foraRegN) + '</button>'
          : '') +
        (eq === 'sem' ? '<button type="button" class="sv-rbtn" data-lote="novo" data-id="">+ lote</button>' : '') +
        '</div>';
      if (!visiveis.length) {
        html += '<div class="sv-empty"><span>' +
          (state.mostrarAVencer ? 'Nenhum serviço desta equipe.' : 'Nenhum serviço vencendo ou atrasado.') +
          '</span></div>';
      } else {
        html += visiveis.map((s) => linhaServico(s, {
          seq: numeros ? (numeros.get(s.doc) || '') : '',
          somenteLeitura: s.vencTs > hojeTs || !!s.foraCorte,
          foraCorte: !!s.foraCorte
        })).join('');
      }
      html += '</div>';
    });
    html += '</div></div>';

    html += htmlLotes();
    return html;
  }

  function loteCardHTML(l) {
    const ativo = state.loteAtivo === l.id;
    const oculto = state.lotesOcultos.has(l.id);
    const docs = l.docs.filter((d) => state.porDoc.has(d)).length;
    return '<div class="sv-lote-card' + (ativo ? ' on' : '') + (oculto ? ' oculta' : '') + '" data-lotecard="' + esc(l.id) + '"' +
      ' role="button" tabindex="0" aria-pressed="' + (ativo ? 'true' : 'false') + '"' +
      ' title="' + (ativo ? 'Ocultar a rota do lote no mapa' : 'Mostrar a rota do lote no mapa') + '">' +
      '<div class="sv-lote-bar" style="background:var(--today)"></div>' +
      '<div class="sv-lote-main">' +
      '  <div class="sv-lote-name"><span>' + esc(l.nome || 'Lote') + '</span>' +
      '<span class="sv-tn">' + docs + ' serviço(s)</span>' +
      '<span class="sv-tn">sem equipe</span>' +
      (oculto ? '<span class="sv-cd-mut">oculto no mapa</span>' : '') +
      '<span class="sv-cd-route">' + (ativo ? 'rota no mapa' : 'mostrar rota no mapa') + '</span></div>' +
      '  <div class="sv-lote-acts">' +
      '    <button type="button" class="sv-card-eye' + (oculto ? ' off' : '') + '" data-lote-vis="' + esc(l.id) + '" ' +
      'title="' + (oculto ? 'Mostrar' : 'Ocultar') + ' os serviços deste lote no mapa" ' +
      'aria-label="' + (oculto ? 'Mostrar' : 'Ocultar') + ' serviços deste lote no mapa" aria-pressed="' + (!oculto) + '">' +
      (oculto ? ICON.eyeOff : ICON.eye) + '</button>' +
      '    <button class="sv-btn-sm primary" data-lote="open" data-id="' + esc(l.id) + '">Abrir</button>' +
      '    <button class="sv-btn-sm" data-lote="opt" data-id="' + esc(l.id) + '" title="Ordenar o lote por proximidade (respeita as âncoras)">Otimizar</button>' +
      '    <button class="sv-btn-sm" data-lote="ren" data-id="' + esc(l.id) + '" title="Renomear este lote">Renomear</button>' +
      '    <button class="sv-btn-sm" data-lote="merge" data-id="' + esc(l.id) + '" title="Mesclar com outro lote">' +
      (state.loteMergePendente === l.id ? 'Cancelar mescla' : 'Mesclar') + '</button>' +
      '<button class="sv-btn-sm danger" data-lote="del" data-id="' + esc(l.id) + '">Excluir</button>' +
      '  </div>' +
      '</div></div>';
  }

  function htmlLotes() {
    // Só existem lotes do dia (sem equipe). Serviço despachado sai do lote e
    // passa a viver na aba Equipes.
    const dias = state.lotes.filter((l) => (l.equipe || 'sem') === 'sem');
    let h = '<div class="sv-lotes">';
    h += '<div class="' + dobraClass('lotesDia') + '" data-fold="lotesDia">' +
      '<div class="sv-sec-h sticky">' + foldBtn('lotesDia', 'Lotes do dia', dias.length) +
      '<span class="sv-sp"></span>' +
      '<button type="button" data-lote="novo" data-id="">Novo lote</button></div>';
    if (!dias.length) {
      h += '<div class="sv-empty"><b>Nenhum lote do dia</b>' +
        '<span>Use o Laço no mapa para selecionar serviços sem equipe e montar um lote.</span></div>';
    } else {
      dias.forEach((l) => { h += loteCardHTML(l); });
    }
    h += '</div></div>';
    return h;
  }

  function htmlServicos() {
    // A aba Servicos mostra so os tipos escolhidos no filtro de OS do Geomapas.
    // Servicos sem equipe ja agrupados em um lote ficam so na aba Equipes.
    // So aqui o filtro de tipos vale: Equipes e mapa mostram todos os servicos.
    const todos = servicosFiltrados().filter((s) => s.extra ||
      (SERVICOS_ABA_SERVICOS.has(s.srv) && srvPassa(s.srv)));
    const emLote = new Set();
    state.lotes.forEach((l) => l.docs.forEach((d) => emLote.add(d)));
    const lista = todos.filter((s) => (s.equipe || 'sem') !== 'sem' || !emLote.has(s.doc));
    if (!lista.length) {
      return '<div class="sv-empty"><b>Nenhum serviço corresponde aos filtros</b>' +
        '<span>Ajuste o critério de data, as equipes ou os tipos de serviço.</span></div>';
    }
    return lista.map((s) => linhaServico(s, {
      seq: temRotaReal(s) ? (state.rotaNum === 'visivel' ? '' : s.rotaRank + 1) : ''
    })).join('');
  }

  function htmlExtras() {
    let h = '<div class="sv-form">' +
      '<input id="sv-extra-input" type="text" placeholder="Documento ou UC para incluir como extra" autocomplete="off">' +
      '<button class="sv-btn-sm primary" id="sv-extra-btn" type="button">Incluir</button></div>';
    h += '<div class="sv-sec-h sticky">Extras <span class="sv-sp"></span>' +
      '<span style="font-weight:500;text-transform:none;letter-spacing:0">serviços fora do corte de data</span></div>';
    const itens = state.extras.map((d) => state.porDoc.get(d) || state.todosPorDoc.get(d)).filter(Boolean).filter(passaCidade);
    const faltando = state.extras.filter((d) => !state.porDoc.has(d) && !state.todosPorDoc.has(d));
    if (!itens.length && !faltando.length) {
      h += '<div class="sv-empty"><b>Nenhum extra incluído</b>' +
        '<span>Extras são serviços fora do corte de data que continuam visíveis no mapa.</span></div>';
      return h;
    }
    h += itens.map((s) => {
      return '<div class="sv-item sv-extra ' + statusDe(s) + '" data-doc-item="' + esc(s.doc) + '">' +
        '<div class="sv-ord">' + (s.rotaRank != null ? s.rotaRank : '') + '</div>' +
        '<div class="sv-date"><b>' + fmtCurto(s.venc) + '</b>extra</div>' +
        '<div class="sv-main"><div class="sv-l1"><span class="sv-tag">' + esc(s.srv) + '</span>' +
        '<span class="sv-eq" style="color:' + corEquipe(s.equipe) + '">' + (s.equipe ? esc(s.equipe) : 'sem equipe') + '</span>' +
        '<span class="sv-doc">doc ' + esc(s.doc) + '</span></div>' +
        '<div class="sv-addr">' + esc(s.rua) + (s.bairro ? ' — ' + esc(s.bairro) : '') + '</div>' +
        '<div class="sv-meta">UC ' + esc(s.uc) + ' · fora do corte (' + rotuloRegra() + ')</div></div>' +
        '<div class="sv-rowacts">' +
        '<button class="sv-mini danger" data-mini="rmextra" data-doc="' + esc(s.doc) + '" title="Remover dos extras">' + ICON.trash + '</button>' +
        '</div></div>';
    }).join('');
    if (faltando.length) {
      h += '<div class="sv-empty"><span>Documentos ainda não carregados: ' + faltando.map(esc).join(', ') + '</span></div>';
    }
    return h;
  }

  function htmlArquivados() {
    let h = '<div class="sv-sec-h sticky">Arquivados <span class="sv-sp"></span>' +
      '<span style="font-weight:500;text-transform:none;letter-spacing:0">ocultos das listas · restauráveis</span></div>';
    if (!state.arquivados.length) {
      h += '<div class="sv-empty"><b>Nenhum serviço arquivado</b>' +
        '<span>Arquivar um serviço apenas o oculta; ele pode ser restaurado a qualquer momento.</span></div>';
      return h;
    }
    h += state.arquivados.slice().sort((a, b) => b.quando - a.quando).map((a) => {
      return '<div class="sv-item sv-read">' +
        '<div class="sv-ord"></div>' +
        '<div class="sv-date"><b>' + fmtCurto(new Date(a.quando)) + '</b>arq.</div>' +
        '<div class="sv-main"><div class="sv-l1"><span class="sv-tag">' + esc(a.srv || '—') + '</span>' +
        '<span class="sv-doc">doc ' + esc(a.doc) + '</span></div>' +
        '<div class="sv-addr">' + esc(a.rua || '') + (a.bairro ? ' — ' + esc(a.bairro) : '') + '</div>' +
        '<div class="sv-meta">UC ' + esc(a.uc || '—') + (a.extra ? ' · era extra' : '') + '</div></div>' +
        '<div class="sv-rowacts">' +
        '<button class="sv-mini safe" data-mini="rest" data-doc="' + esc(a.doc) + '" title="Restaurar serviço">' + ICON.undo + '</button>' +
        '</div></div>';
    }).join('');
    return h;
  }

  function htmlDetalhe() {
    const doc = state.docDetalhe;
    const s = state.porDoc.get(doc) || state.todosPorDoc.get(doc);
    if (!s) {
      return '<div class="sv-empty"><b>Serviço não encontrado</b>' +
        '<button class="sv-btn-sm" data-voltar="equipes">Voltar</button></div>';
    }
    const item = state.porDoc.has(doc) ? s : comRegra(s);
    const zona = zonaDoPonto(item.lon, item.lat);
    const atrasado = item.vencTs < hoje0().getTime();
    let h = '<div class="sv-detail-hdr">' +
      '<button class="sv-back" data-voltar="equipes" title="Voltar">' + ICON.back + '</button>' +
      '<div class="sv-detail-ttl">' + esc(item.srv) + ' · doc ' + esc(item.doc) +
      '<span class="sv-detail-sub">' + (item.equipe ? 'Equipe ' + esc(item.equipe) : 'Sem equipe') + '</span></div></div>';
    h += '<div class="sv-dl">' +
      row('Endereço', esc(item.rua) + (item.bairro ? ' — ' + esc(item.bairro) : '')) +
      row('Endereço completo', esc(item.endereco)) +
      row('UC', esc(item.uc)) +
      row('Protocolo', item.protocolo ? esc(item.protocolo) : '—') +
      row('Etapa', item.estagio != null ? esc(item.estagio) : '—') +
      row('Limite', esc(fmtBR(item.marca)) + (item.contaAnterior ? ' (antes das ' + CONFIG.horaCorte + 'h · conta em ' + esc(fmtBR(item.marca)) + ')' : '')) +
      row('Vencimento', esc(fmtBR(item.venc)) + (atrasado ? ' · atrasado' : (item.vencTs === hoje0().getTime() ? ' · vence hoje' : ''))) +
      row('Regra', esc(rotuloRegra())) +
      row('Região', zona ? rotuloZona(zona) : 'sem divisão desenhada') +
      row('Rota real', item.rotaRank != null ? 'posição ' + item.rotaRank : '—') +
      '</div>';
    h += '<div class="sv-detail-acts">' +
      '<button class="sv-btn-sm" data-act="centrar" data-doc="' + esc(doc) + '">Centralizar</button>' +
      '<a class="sv-btn-sm" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + item.lat + ',' + item.lon + '">Google Maps</a>' +
      (state.porDoc.has(doc)
        ? '<button class="sv-btn-sm danger" data-act="arq" data-doc="' + esc(doc) + '">Arquivar</button>'
        : '<button class="sv-btn-sm" data-act="rest" data-doc="' + esc(doc) + '">Restaurar</button>') +
      '</div>';
    return h;

    function row(k, v) {
      return '<div class="sv-dl-row"><div class="sv-dl-k">' + k + '</div><div class="sv-dl-v">' + v + '</div></div>';
    }
  }

  // ============================ ACOES SOBRE SERVICOS ============================
  function selecionarServico(doc) {
    const s = state.porDoc.get(doc) || state.todosPorDoc.get(doc);
    if (!s) return;
    fecharPops();
    centralizar(state.porDoc.has(doc) ? s : comRegra(s));
    if (state.source) {
      state.source.getFeatures().forEach((f) => {
        if (f.get('doc') === doc) abrirPopup(f);
      });
    }
  }

  function abrirDetalhe(doc) {
    state.aba = 'detalhe';
    state.docDetalhe = doc;
    renderLista();
  }

  function arquivarServico(doc) {
    const s = state.porDoc.get(doc) || state.todosPorDoc.get(doc) ||
      state.buscaItens.find((x) => x.doc === doc) || state.wbItens.get(doc);
    if (!s) return;
    if (state.arquivados.some((a) => a.doc === doc)) return;
    state.arquivados.push({
      doc: s.doc, srv: s.srv, rua: s.rua, bairro: s.bairro, uc: s.uc,
      extra: !!s.extra, quando: Date.now()
    });
    salvarArquivados();
    montarServicos();
    renderTally();
    renderLista();
    desenharMapa();
    toast('Serviço ' + doc + ' arquivado (pode ser restaurado).', { tipo: 'usuario' });
  }

  function restaurarServico(doc) {
    const i = state.arquivados.findIndex((a) => a.doc === doc);
    if (i === -1) return;
    state.arquivados.splice(i, 1);
    salvarArquivados();
    montarServicos();
    renderTally();
    renderLista();
    desenharMapa();
    toast('Serviço ' + doc + ' restaurado.', { tipo: 'usuario' });
  }

  function removerExtra(doc) {
    const i = state.extras.indexOf(doc);
    if (i === -1) return;
    state.extras.splice(i, 1);
    salvarExtras();
    salvarExtrasDados();
    montarServicos();
    renderTally();
    renderLista();
    desenharMapa();
    flashStatus('Extra removido');
  }

  // ============================ ROTA DO LOTE (MAPA) ============================
  function acharLote(id) {
    return state.lotes.find((l) => l.id === id);
  }

  function estilizarRotaLote(feature) {
    const ol = window.ol;
    if (!ol) return undefined;
    const tipo = feature.get('svLote');
    if (tipo === 'linha') {
      return new ol.style.Style({
        stroke: new ol.style.Stroke({ color: '#e3a008', width: 3, lineDash: [8, 6] })
      });
    }
    // Seta no meio de cada trecho: mostra o sentido da rota.
    if (tipo === 'seta') {
      return new ol.style.Style({
        text: new ol.style.Text({
          text: '➤',
          font: '600 9px "Segoe UI",system-ui,sans-serif',
          rotation: Number(feature.get('svAng')) || 0,
          declutterMode: 'hide',
          fill: new ol.style.Fill({ color: '#c98a00' }),
          stroke: new ol.style.Stroke({ color: '#ffffff', width: 2 })
        })
      });
    }
    const n = feature.get('svNum');
    if (!n) return undefined;
    return new ol.style.Style({
      text: new ol.style.Text({
        text: String(n),
        font: '700 11px "Segoe UI",system-ui,sans-serif',
        offsetY: 22,
        overflow: true,
        declutterMode: 'hide',
        fill: new ol.style.Fill({ color: '#8a5a00' }),
        stroke: new ol.style.Stroke({ color: '#ffffff', width: 3 })
      })
    });
  }

  function removerCamada(nome, ref) {
    if (!state.map) return;
    // Remove tambem eventuais camadas orfas (se uma atualizacao anterior falhou
    // no meio, a rota antiga ficaria desenhada por baixo da nova).
    const alvos = [];
    if (ref && ref.camada) alvos.push(ref.camada);
    try {
      state.map.getLayers().forEach((c) => {
        if (c && c.get && c.get('name') === nome && alvos.indexOf(c) === -1) alvos.push(c);
      });
    } catch (e) { /* ignore */ }
    alvos.forEach((c) => { try { state.map.removeLayer(c); } catch (e) { /* ignore */ } });
  }

  function limparRotaLote() {
    const p = state.camadaLote;
    state.camadaLote = null;
    removerCamada('sv-lote', p);
  }

  function atualizarRotaLote() {
    limparRotaLote();
    const id = state.loteAtivo;
    if (!id || !state.map || !window.ol) return;
    const l = acharLote(id);
    if (!l) {
      state.loteAtivo = null;
      return;
    }
    // Enquanto o editor de lote esta aberto, a rota salva fica fora do mapa:
    // so a previa (que acompanha as mudancas) aparece, sem linhas sobrepostas.
    if (state.selecaoLote) return;
    // Equipe oculta no mapa tambem esconde a rota do lote dela.
    if (state.eqOcultas.has(l.equipe || 'sem')) return;
    // Lote oculto no mapa esconde tambem a rota do lote.
    if (state.lotesOcultos.has(id)) return;
    const ol = window.ol;
    const pontos = l.docs
      .map((d) => state.porDoc.get(d))
      .filter((s) => s && Number.isFinite(s.lon) && Number.isFinite(s.lat));
    if (!pontos.length) return;
    try {
      const coords = pontos.map((s) => ol.proj.fromLonLat([s.lon, s.lat]));
      const fonte = new ol.source.Vector();
      if (coords.length > 1 && ol.geom && ol.geom.LineString) {
        fonte.addFeature(new ol.Feature({
          geometry: new ol.geom.LineString(coords),
          svLote: 'linha'
        }));
      }
      pontos.forEach((s, i) => {
        fonte.addFeature(new ol.Feature({
          geometry: new ol.geom.Point(coords[i]),
          svLote: 'parada',
          svNum: i + 1,
          doc: s.doc
        }));
      });
      // Setas de sentido no meio dos trechos longos.
      for (let i = 1; i < coords.length; i += 1) {
        const a = coords[i - 1];
        const b = coords[i];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        if (Math.sqrt(dx * dx + dy * dy) < 60) continue;
        fonte.addFeature(new ol.Feature({
          geometry: new ol.geom.Point([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]),
          svLote: 'seta',
          svAng: Math.atan2(dy, dx)
        }));
      }
      const camada = new ol.layer.Vector({
        name: 'sv-lote',
        source: fonte,
        zIndex: 1410,
        declutter: true,
        visible: state.modo,
        style: estilizarRotaLote
      });
      state.map.addLayer(camada);
      state.camadaLote = { camada: camada, fonte: fonte, loteId: id };
    } catch (e) { /* mapa sem suporte a rota do lote */ }
  }

  // ---- Rota tracejada da equipe aberta (mesma idea da rota do lote) ----
  function limparRotaEquipe() {
    const p = state.camadaEquipeRota;
    state.camadaEquipeRota = null;
    if (!state.map) return;
    const alvos = [];
    if (p && p.camada) alvos.push(p.camada);
    try {
      state.map.getLayers().forEach((c) => {
        if (c && c.get && c.get('name') === 'sv-equipe-rota' && alvos.indexOf(c) === -1) alvos.push(c);
      });
    } catch (e) { /* ignore */ }
    alvos.forEach((c) => { try { state.map.removeLayer(c); } catch (e) { /* ignore */ } });
  }

  function atualizarRotaEquipe() {
    limparRotaEquipe();
    const eq = state.equipeAberta;
    if (!eq || eq === 'sem' || !state.map || !window.ol) return;
    if (state.eqOcultas.has(eq)) return;
    const ol = window.ol;
    const feats = (state.source && state.source.getFeatures) ? state.source.getFeatures() : [];
    const pontos = feats
      .filter((f) => f.get && f.get('svTipo') === 'vencendo' && String(f.get('equipe') || 'sem') === String(eq))
      .sort((a, b) => {
        const ra = a.get('rotaRank'); const rb = b.get('rotaRank');
        const na = ra == null ? Infinity : Number(ra);
        const nb = rb == null ? Infinity : Number(rb);
        if (na !== nb) return na - nb;
        return (a.get('vencTs') || 0) - (b.get('vencTs') || 0);
      })
      .map((f) => f.getGeometry && f.getGeometry().getCoordinates ? f.getGeometry().getCoordinates() : null)
      .filter((c) => Array.isArray(c));
    if (pontos.length < 2) return;
    try {
      const fonte = new ol.source.Vector();
      fonte.addFeature(new ol.Feature({ geometry: new ol.geom.LineString(pontos), svEqRota: 'linha' }));
      const camada = new ol.layer.Vector({
        name: 'sv-equipe-rota',
        source: fonte,
        zIndex: 1390,
        visible: state.modo,
        style: new ol.style.Style({ stroke: new ol.style.Stroke({ color: corEquipe(eq), width: 3, lineDash: [8, 6] }) })
      });
      state.map.addLayer(camada);
      state.camadaEquipeRota = { camada: camada, fonte: fonte };
    } catch (e) { /* mapa sem suporte a rota da equipe */ }
  }

  function alternarRotaLote(id) {
    if (!acharLote(id)) return;
    state.loteAtivo = state.loteAtivo === id ? null : id;
    renderLista();
    flashStatus(state.loteAtivo ? 'Rota do lote no mapa' : 'Rota do lote ocultada');
  }

  function renomearLote(id) {
    const l = acharLote(id);
    if (!l) return;
    const nome = prompt('Nome do lote', l.nome);
    if (nome == null) return;
    const t = String(nome).trim();
    if (!t || t === l.nome) return;
    l.nome = t.slice(0, 40);
    salvarLotes();
    renderLista();
    flashStatus('Lote renomeado');
  }

  function otimizarLote(id) {
    const l = acharLote(id);
    if (!l || l.docs.length < 2) return;
    const ancoras = Object.keys(l.ordem || {}).length;
    l.docs = otimizarComAncoras(l.docs, l.ordem || {});
    salvarLotes();
    renderLista();
    flashStatus(ancoras ? 'Lote otimizado a partir da âncora' : 'Lote otimizado');
  }

  function excluirLote(id) {
    const i = state.lotes.findIndex((l) => l.id === id);
    if (i === -1) return;
    const l = state.lotes[i];
    if (state.loteMergePendente === id) state.loteMergePendente = null;
    if (state.editandoLote === id) fecharWorkbench();
    state.lotes.splice(i, 1);
    if (state.loteAtivo === id) state.loteAtivo = null;
    salvarLotes();
    if (state.lotesOcultos.has(id)) { state.lotesOcultos.delete(id); salvarLotesOcultos(); desenharMapa(); }
    renderLista();
    toast('Lote "' + (l.nome || 'Lote') + '" excluído.', { tipo: 'usuario' });
  }

  function mesclarLotes(origemId, destinoId) {
    const o = acharLote(origemId);
    const d = acharLote(destinoId);
    if (!o || !d || o === d) return;
    const docs = new Set((d.docs || []).map(String));
    (o.docs || []).forEach((x) => docs.add(String(x)));
    d.docs = Array.from(docs);
    d.ordem = Object.assign({}, o.ordem || {}, d.ordem || {});
    d.ignorados = Array.from(new Set((d.ignorados || []).concat(o.ignorados || [])));
    d.origemDia = Object.assign({}, o.origemDia || {}, d.origemDia || {});
    const i = state.lotes.indexOf(o);
    if (i >= 0) state.lotes.splice(i, 1);
    if (state.loteAtivo === origemId) state.loteAtivo = destinoId;
    if (state.editandoLote === origemId) state.editandoLote = destinoId;
    if (state.lotesOcultos.has(origemId)) { state.lotesOcultos.delete(origemId); salvarLotesOcultos(); }
    salvarLotes();
    renderLista();
    desenharMapa();
    toast('Lotes mesclados em "' + (d.nome || 'Lote') + '".', { tipo: 'usuario' });
  }

  function mesclarLoteUI(id) {
    if (state.loteMergePendente && state.loteMergePendente !== id) {
      const origem = state.loteMergePendente;
      state.loteMergePendente = null;
      mesclarLotes(origem, id);
      return;
    }
    if (state.loteMergePendente === id) {
      state.loteMergePendente = null;
      renderLista();
      toast('Mescla cancelada.', { tipo: 'sistema' });
      return;
    }
    state.loteMergePendente = id;
    renderLista();
    toast('Clique em "Mesclar" em outro lote para unir.', { tipo: 'sistema' });
  }

  // ============================ FILTROS ============================
  function aplicarFiltros() {
    sincronizarChips();
    renderTally();
    renderLista();
    desenharMapa();
  }

  function tiposVisiveisAtuais() {
    if (!state.ui || !state.ui.srvPop) return [];
    const todos = Array.from(state.ui.srvPop.querySelectorAll('input[data-srvopt]')).map((i) => i.value);
    if (state.srvNenhum) return [];
    if (!state.srvSel.size) return todos;
    return todos.filter((t) => state.srvSel.has(t));
  }

  function htmlPresets(tipo, equipes) {
    const ehEq = tipo === 'eq';
    const arr = ehEq ? state.presetsEq : state.presetsSrv;
    const max = ehEq ? 4 : 8;
    const ed = ehEq ? state.presetEdit : null;
    let h = '<div class="sv-presets">' +
      '<div class="sv-presets-hdr"><span class="sv-presets-ttl">' +
      (ehEq ? 'Minhas equipes' : 'Meus serviços') + '</span>' +
      '<button type="button" class="sv-mini safe" data-preset-new="' + tipo + '" ' +
      'title="Salvar a seleção atual como predefinição (salva automático)" aria-label="Salvar predefinição"' +
      (arr.length >= max ? ' disabled' : '') + '>' + ICON.plus + '</button></div>' +
      '<div class="sv-presets-list">';
    arr.forEach((p, i) => {
      const n = ehEq ? p.equipes.length : p.tipos.length;
      const on = presetAtivo(tipo, p);
      h += '<div class="sv-preset' + (on ? ' on' : '') + '" role="button" tabindex="0" ' +
        'data-preset-apply="' + tipo + '" data-i="' + i + '" ' +
        'title="Clique para aplicar esta predefinição" aria-label="Aplicar predefinição">' +
        '<span class="sv-preset-name">' + esc(p.nome) + '</span>' +
        '<span class="sv-preset-n">' + n + '</span>' +
        '<button type="button" class="sv-mini safe" data-preset-edit="' + tipo + '" data-i="' + i + '" ' +
        'title="' + (ehEq ? 'Editar nome e equipes' : 'Editar o nome') + '" aria-label="Editar predefinição">' +
        ICON.pencil + '</button>' +
        '<button type="button" class="sv-mini danger" data-preset-del="' + tipo + '" data-i="' + i + '" ' +
        'title="Remover predefinição" aria-label="Remover predefinição">' + ICON.trash + '</button>' +
        '</div>';
      if (ed && ed.i === i) {
        h += '<div class="sv-preset-edit">' +
          '<input type="text" maxlength="30" data-preset-nome autocomplete="off" spellcheck="false" ' +
          'aria-label="Nome da predefinição" value="' + esc(ed.nome) + '">' +
          (equipes || []).map((eq) => '<label class="sv-opt"><input type="checkbox" data-preset-eq value="' + esc(eq) + '"' +
            (ed.sel.has(eq) ? ' checked' : '') + '><span class="sv-opt-t">' +
            (eq === 'sem' ? 'Sem equipe' : 'Equipe ' + esc(eq)) + '</span></label>').join('') +
          '<div class="sv-preset-edit-acts">' +
          '<button type="button" class="sv-mini safe" data-preset-save data-i="' + i + '">Salvar</button>' +
          '<button type="button" class="sv-mini" data-preset-cancel>Cancelar</button>' +
          '</div></div>';
      }
    });
    if (!arr.length) {
      h += '<div class="sv-presets-vazio">Nenhuma predefinição. Marque a seleção e use o botão +.</div>';
    }
    h += '</div></div>';
    return h;
  }

  // Indica se a predefinicao corresponde ao filtro aplicado agora.
  function presetAtivo(tipo, p) {
    if (!p) return false;
    if (tipo === 'eq') {
      const eq = p.equipes || [];
      return eq.length > 0 && state.eqSel.size === eq.length && eq.every((e) => state.eqSel.has(e));
    }
    const cur = tiposVisiveisAtuais();
    return cur.length === (p.tipos || []).length && (p.tipos || []).every((t) => cur.indexOf(t) !== -1);
  }

  function criarPreset(tipo) {
    const ehEq = tipo === 'eq';
    const arr = ehEq ? state.presetsEq : state.presetsSrv;
    const max = ehEq ? 4 : 8;
    if (arr.length >= max) {
      flashStatus('Limite de ' + max + ' predefinições atingido.');
      return;
    }
    if (ehEq) {
      if (!state.eqSel.size) {
        flashStatus('Marque as equipes antes de salvar a predefinição.');
        return;
      }
      arr.push({ nome: 'Equipe ' + (arr.length + 1), equipes: Array.from(state.eqSel) });
    } else {
      arr.push({ nome: 'Serviço ' + (arr.length + 1), tipos: tiposVisiveisAtuais() });
    }
    salvarPresets();
    preencherFiltros();
    flashStatus('Predefinição salva. Use o lápis para renomear.');
  }

  function editarPreset(tipo, i) {
    const ehEq = tipo === 'eq';
    const arr = ehEq ? state.presetsEq : state.presetsSrv;
    const p = arr[i];
    if (!p) return;
    if (ehEq) {
      // Editor inline: nome + equipes marcáveis, salvo no botão Salvar.
      state.presetEdit = { i: i, nome: p.nome, sel: new Set(p.equipes || []) };
      preencherFiltros();
      requestAnimationFrame(posicionarEqPop);
      return;
    }
    const nome = prompt('Nome da predefinição', p.nome);
    if (nome == null) return;
    const t = String(nome).trim();
    if (!t || t === p.nome) return;
    p.nome = t.slice(0, 30);
    salvarPresets();
    preencherFiltros();
    flashStatus('Predefinição renomeada para "' + p.nome + '".');
  }

  function salvarPresetEdit() {
    const ed = state.presetEdit;
    if (!ed) return;
    if (!ed.sel.size) {
      flashStatus('Marque ao menos uma equipe na predefinição.');
      return;
    }
    const p = state.presetsEq[ed.i];
    const inp = state.ui && state.ui.eqPop ? state.ui.eqPop.querySelector('[data-preset-nome]') : null;
    const nome = inp ? String(inp.value).trim() : '';
    if (p) {
      if (nome) p.nome = nome.slice(0, 30);
      p.equipes = Array.from(ed.sel);
    }
    state.presetEdit = null;
    salvarPresets();
    preencherFiltros();
    requestAnimationFrame(posicionarEqPop);
    flashStatus('Predefinição salva.');
  }

  function aplicarPreset(tipo, i) {
    const ehEq = tipo === 'eq';
    const p = ehEq ? state.presetsEq[i] : state.presetsSrv[i];
    if (!p) return;
    state.presetEdit = null;
    if (ehEq) {
      state.eqSel = new Set(p.equipes);
      preencherFiltros();
    } else {
      const disponiveis = new Set(Array.from(state.ui.srvPop.querySelectorAll('input[data-srvopt]')).map((x) => x.value));
      const visiveis = p.tipos.filter((t) => disponiveis.has(t));
      if (!visiveis.length) {
        state.srvSel.clear();
        state.srvNenhum = true;
      } else if (visiveis.length >= disponiveis.size) {
        state.srvSel.clear();
        state.srvNenhum = false;
      } else {
        state.srvSel = new Set(visiveis);
        state.srvNenhum = false;
      }
      preencherFiltros();
      sincronizarGruposSrv();
    }
    aplicarFiltros();
    flashStatus('Predefinição "' + p.nome + '" aplicada.');
    toast('Predefinição "' + p.nome + '" aplicada.', { tipo: 'usuario' });
    if (ehEq) requestAnimationFrame(posicionarEqPop);
    else requestAnimationFrame(posicionarSrvPop);
  }

  function removerPreset(tipo, i) {
    const ehEq = tipo === 'eq';
    const arr = ehEq ? state.presetsEq : state.presetsSrv;
    if (!arr[i]) return;
    if (!window.confirm('Remover a predefinição "' + arr[i].nome + '"?')) return;
    const nome = arr[i].nome;
    state.presetEdit = null;
    arr.splice(i, 1);
    salvarPresets();
    preencherFiltros();
    flashStatus('Predefinição "' + nome + '" removida.');
  }

  // Opções do filtro de tipos: o catálogo inteiro, sempre. O mapa não é a
  // fonte das opções — um tipo sem serviço carregado continua listado (com 0).
  // Tipos fora do catálogo que aparecem nos dados entram em "Outros".
  // Tipos que aparecem no filtro oficial: só o conjunto escolhido na edição.
  function tiposDoFiltro() {
    return new Set(state.srvFiltroVisiveis);
  }

  // Universo do modo edição: todo o catálogo + tipos da aba Serviços presentes
  // nos dados (para poder incluir tipos fora do catálogo no filtro).
  function catalogoSrvCompleto(universo) {
    const set = new Set();
    CATALOGO_SERVICOS.forEach((g) => g.itens.forEach((it) => set.add(it[0])));
    universo.forEach((s) => { if (SERVICOS_ABA_SERVICOS.has(s.srv)) set.add(s.srv); });
    return set;
  }

  // Renderiza um grupo do popup. No modo edição lista o grupo inteiro com
  // checkboxes de visibilidade (`data-srvvis`); no modo normal, só os tipos já
  // visíveis com os checkboxes de seleção (`data-srvopt`).
  function htmlGrupoSrv(g, gi, contagem, edicao) {
    const itens = edicao ? g.itens : g.itens.filter((it) => state.srvFiltroVisiveis.has(it[0]));
    if (!itens.length) return '';
    const n = (cod) => contagem.get(cod) || 0;
    const attrGrp = edicao ? 'data-srvvisgrp' : 'data-srvgrp';
    const attrItem = edicao ? 'data-srvvis' : 'data-srvopt';
    const marcado = (cod) => edicao ? state.srvFiltroVisiveis.has(cod) : state.srvSel.has(cod);
    const total = itens.reduce((acc, it) => acc + n(it[0]), 0);
    const grpMarcado = edicao && itens.every((it) => state.srvFiltroVisiveis.has(it[0]));
    return '<div class="sv-srvgrp"><div class="sv-srvgrp-hdr">' +
      '<label class="sv-srvgrp-lbl" title="' + (edicao ? 'Mostrar/ocultar a categoria inteira no filtro' : 'Marcar/desmarcar a categoria inteira') + '">' +
      '<input type="checkbox" ' + attrGrp + '="' + gi + '" value="__grp__' + gi + '"' + (grpMarcado ? ' checked' : '') + '>' +
      '<span>' + esc(g.nome) + '</span></label>' +
      '<span class="sv-opt-n">' + total + '</span></div>' +
      itens.map((it) => {
        return '<label class="sv-opt sv-srvgrp-item"><input type="checkbox" ' + attrItem +
          ' data-srvgrp-item="' + gi + '" value="' + esc(it[0]) + '"' + (marcado(it[0]) ? ' checked' : '') + '>' +
          '<span class="sv-opt-t">' + esc(it[1]) + '</span>' +
          '<span class="sv-opt-n">' + n(it[0]) + '</span></label>';
      }).join('') + '</div>';
  }

  // Grupo "Outros": tipos fora do catálogo (visíveis ou, na edição, presentes
  // nos dados).
  function htmlOutrosSrv(cods, contagem, edicao) {
    if (!cods.length) return '';
    const n = (cod) => contagem.get(cod) || 0;
    const attrGrp = edicao ? 'data-srvvisgrp' : 'data-srvgrp';
    const attrItem = edicao ? 'data-srvvis' : 'data-srvopt';
    const marcado = (cod) => edicao ? state.srvFiltroVisiveis.has(cod) : state.srvSel.has(cod);
    const total = cods.reduce((acc, c) => acc + n(c), 0);
    const grpMarcado = edicao && cods.every((c) => state.srvFiltroVisiveis.has(c));
    return '<div class="sv-srvgrp"><div class="sv-srvgrp-hdr">' +
      '<label class="sv-srvgrp-lbl"><input type="checkbox" ' + attrGrp + '="outros" value="__grp__outros"' + (grpMarcado ? ' checked' : '') + '>' +
      '<span>Outros</span></label><span class="sv-opt-n">' + total + '</span></div>' +
      cods.sort().map((cod) => {
        return '<label class="sv-opt sv-srvgrp-item"><input type="checkbox" ' + attrItem +
          ' data-srvgrp-item="outros" value="' + esc(cod) + '"' + (marcado(cod) ? ' checked' : '') + '>' +
          '<span class="sv-opt-t">' + esc(cod) + '</span>' +
          '<span class="sv-opt-n">' + n(cod) + '</span></label>';
      }).join('') + '</div>';
  }

  function preencherFiltros() {
    if (!state.ui) return;
    // Filtros listam todas as equipes e tipos carregados, ignorando o corte de
    // data (arquivados continuam ocultos): o corte só corta a lista, não as
    // opções do filtro.
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    const universo = Array.from(state.todosPorDoc.values()).filter((s) => !arquivados.has(s.doc));
    const equipes = Array.from(new Set(universo.map((s) => s.equipe || 'sem'))).sort((a, b) => {
      if (a === 'sem') return 1;
      if (b === 'sem') return -1;
      return String(a).localeCompare(String(b), 'pt-BR', { numeric: true });
    });
    state.ui.eqPop.innerHTML = htmlPresets('eq', equipes) +
      '<div class="sv-pop-hdr"><b>Equipes</b><button type="button" data-all-eq>todas</button></div>' +
      (equipes.length ? equipes.map((eq) => {
        const n = universo.filter((s) => (s.equipe || 'sem') === eq).length;
        return '<label class="sv-opt"><input type="checkbox" data-eqopt value="' + esc(eq) + '"' +
          (state.eqSel.has(eq) ? ' checked' : '') + '>' +
          '<span class="sv-opt-t"><span class="sv-dot" style="display:inline-block;width:9px;height:9px;border-radius:50%;' +
          'background:' + corEquipe(eq) + ';margin-right:6px"></span>' + (eq === 'sem' ? 'Sem equipe' : 'Equipe ' + esc(eq)) + '</span>' +
          '<span class="sv-opt-n">' + n + '</span></label>';
      }).join('') : '<div class="sv-pop-hdr"><span>Nenhuma equipe carregada</span></div>');

    // Tipos do filtro: só o conjunto escolhido (edição). No modo edição mostra
    // o catálogo inteiro para incluir/excluir tipos do filtro oficial.
    const presentes = tiposDoFiltro();
    const eqValidas = new Set(equipes);
    const srvValidas = new Set(presentes);
    Array.from(state.eqSel).forEach((k) => { if (!eqValidas.has(k)) state.eqSel.delete(k); });
    Array.from(state.srvSel).forEach((k) => { if (!srvValidas.has(k)) state.srvSel.delete(k); });

    const edicao = !!state.srvEditMode;
    const contagem = new Map();
    universo.forEach((s) => contagem.set(s.srv, (contagem.get(s.srv) || 0) + 1));

    let html = '<div class="sv-pop-hdr">' +
      '<button type="button" class="sv-edit-srv' + (edicao ? ' on' : '') + '" data-edit-srv ' +
      'title="' + (edicao ? 'Concluir a edição dos tipos do filtro' : 'Editar quais tipos aparecem no filtro') + '">' +
      (edicao ? 'pronto' : 'editar') + '</button>' +
      '<b>' + (edicao ? 'Editar tipos do filtro' : 'Tipos de serviço') + '</b>' +
      (edicao ? '' : '<button type="button" data-all-srv>todos</button>') + '</div>';
    let achou = false;
    CATALOGO_SERVICOS.forEach((g, gi) => {
      const bloco = htmlGrupoSrv(g, gi, contagem, edicao);
      if (!bloco) return;
      achou = true;
      html += bloco;
    });
    const doCatalogo = new Set();
    CATALOGO_SERVICOS.forEach((g) => g.itens.forEach((it) => doCatalogo.add(it[0])));
    const fonte = edicao
      ? new Set([...catalogoSrvCompleto(universo), ...state.srvFiltroVisiveis])
      : presentes;
    const fora = Array.from(fonte).filter((cod) => !doCatalogo.has(cod));
    const blocoOutros = htmlOutrosSrv(fora, contagem, edicao);
    if (blocoOutros) { achou = true; html += blocoOutros; }
    if (!achou) {
      html += '<div class="sv-pop-hdr"><span>' +
        (edicao ? 'Nenhum tipo de serviço' : 'Nenhum tipo escolhido — use editar para adicionar') +
        '</span></div>';
    }
    state.ui.srvPop.innerHTML = (edicao ? '' : htmlPresets('srv')) + html;

    sincronizarGruposSrv();
    sincronizarChips();
    if (!state.ui.srvPop.hidden) requestAnimationFrame(posicionarSrvPop);
    if (!state.ui.eqPop.hidden) requestAnimationFrame(posicionarEqPop);
  }

  // Marca/desmarca as categorias conforme a selecao atual de tipos.
  function sincronizarGruposSrv() {
    if (!state.ui) return;
    const pop = state.ui.srvPop;
    if (!pop) return;
    const todos = Array.from(pop.querySelectorAll('input[data-srvopt]')).map((i) => i.value);
    const sel = new Set(state.srvSel.size ? state.srvSel : (state.srvNenhum ? [] : todos));
    pop.querySelectorAll('input[data-srvgrp]').forEach((g) => {
      const gi = g.getAttribute('data-srvgrp');
      const alvos = Array.from(pop.querySelectorAll('input[data-srvopt][data-srvgrp-item="' + gi + '"]')).map((i) => i.value);
      g.checked = alvos.length > 0 && alvos.every((v) => sel.has(v));
    });
    pop.querySelectorAll('input[data-srvopt]').forEach((i) => {
      i.checked = sel.has(i.value);
    });
  }

  // Modo edição: liga/desliga tipos no filtro oficial. O checkbox do grupo
  // espelha nos itens; tipo que sai do filtro também sai da seleção.
  function editarVisibilidadeSrv(inp) {
    const ehGrp = inp.hasAttribute('data-srvvisgrp');
    const alvos = ehGrp
      ? Array.from(state.ui.srvPop.querySelectorAll(
        'input[data-srvvis][data-srvgrp-item="' + inp.getAttribute('data-srvvisgrp') + '"]'))
      : [inp];
    alvos.forEach((el) => {
      if (ehGrp) el.checked = inp.checked;
      if (inp.checked) state.srvFiltroVisiveis.add(el.value);
      else state.srvFiltroVisiveis.delete(el.value);
    });
    if (!ehGrp) {
      const gi = inp.getAttribute('data-srvgrp-item');
      const grp = state.ui.srvPop.querySelector('input[data-srvvisgrp="' + gi + '"]');
      if (grp) {
        const itens = Array.from(state.ui.srvPop.querySelectorAll(
          'input[data-srvvis][data-srvgrp-item="' + gi + '"]'));
        grp.checked = itens.length > 0 && itens.every((el) => el.checked);
      }
    }
    salvarSrvFiltro();
    Array.from(state.srvSel).forEach((cod) => {
      if (!state.srvFiltroVisiveis.has(cod)) state.srvSel.delete(cod);
    });
    sincronizarChips();
  }

  function sincronizarChips() {
    if (!state.ui) return;
    const arquivados = new Set(state.arquivados.map((a) => a.doc));
    const universo = Array.from(state.todosPorDoc.values()).filter((s) => !arquivados.has(s.doc));
    const totalEq = new Set(universo.map((s) => s.equipe || 'sem')).size;
    state.ui.eqBadge.textContent = state.eqSel.size ? (state.eqSel.size + ' de ' + totalEq) : 'todas';
    state.ui.eqBtn.classList.toggle('on', !!state.eqSel.size);

    const totalSrv = tiposDoFiltro(universo).size;
    state.ui.srvBadge.textContent = state.srvNenhum ? 'nenhum'
      : (state.srvSel.size ? (state.srvSel.size + ' de ' + totalSrv) : 'todos');
    state.ui.srvBtn.classList.toggle('on', state.srvNenhum || !!state.srvSel.size);

    state.ui.ocultar.checked = !!state.ocultarOriginais;
    if (state.ui.ocultarDesp) state.ui.ocultarDesp.checked = !!state.ocultarDespachados;

    // Regioes (contagens sem o filtro de zona, para comparar)
    const temDivisao = state.zonas.length >= 2;
    state.ui.zonaLimpar.hidden = !temDivisao;
    if (state.ui.zonaEditar) {
      state.ui.zonaEditar.hidden = !temDivisao;
      state.ui.zonaEditar.classList.toggle('on', !!(state.tracoEdit && state.tracoEdit.tipo === 'zona'));
    }
    if (state.ui.zonaBtn) state.ui.zonaBtn.hidden = temDivisao && !state.zonaAtiva;
    const base = semZonaFiltro();
    const cont = { norte: 0, sul: 0 };
    base.forEach((s) => {
      const z = zonaDoPonto(s.lon, s.lat);
      if (z) cont[z]++;
    });
    state.ui.rcTodas.textContent = String(base.length);
    state.ui.rcNorte.textContent = String(cont.norte);
    state.ui.rcSul.textContent = String(cont.sul);
    const soma = cont.norte + cont.sul || 1;
    const barras = state.ui.regionBar.querySelectorAll('i');
    if (barras.length === 2) {
      barras[0].style.width = Math.round((cont.norte / soma) * 100) + '%';
      barras[1].style.width = Math.round((cont.sul / soma) * 100) + '%';
    }
    state.ui.zonaWrap.querySelectorAll('[data-zona]').forEach((b) => {
      b.classList.toggle('on', (b.getAttribute('data-zona') || '') === state.zonaSel);
    });

    // Estados das ferramentas (classe .on nos botões, sem texto de estado)
    renderGrupos();

    // Abas
    const ativas = state.ui.panel.querySelectorAll('.sv-tabs [data-aba]');
    ativas.forEach((b) => b.classList.toggle('on', b.getAttribute('data-aba') === state.aba));
  }

  // Popups ancorados ao botao (position:fixed), acima do rodape fixo, virando
  // para cima quando nao ha espaco abaixo.
  function posicionarPop(pop, btn, larguraPadrao) {
    if (!pop || pop.hidden || !btn) return;
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth || larguraPadrao;
    const h = pop.offsetHeight || 0;
    // Se o popup cabe no painel, fica preso dentro dele (nunca sobre o mapa).
    // Os largos (Serviços) não cabem e caem no limite da janela.
    const pr = state.ui && state.ui.panel ? state.ui.panel.getBoundingClientRect() : null;
    const dentro = !!(pr && pr.width && w + 16 <= pr.width);
    const minL = dentro ? pr.left + 8 : 8;
    const maxL = dentro ? pr.right - w - 8 : window.innerWidth - w - 8;
    const left = Math.max(minL, Math.min(r.right - w, maxL));
    let top = r.bottom + 4;
    if (h && top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function posicionarSrvPop() {
    posicionarPop(state.ui && state.ui.srvPop, state.ui && state.ui.srvBtn, Math.min(720, window.innerWidth - 24));
  }

  function posicionarEqPop() {
    posicionarPop(state.ui && state.ui.eqPop, state.ui && state.ui.eqBtn, 380);
  }

  function fecharPops() {
    if (!state.ui) return;
    const estavaEditando = state.srvEditMode;
    state.srvEditMode = false;
    state.ui.eqPop.hidden = true;
    state.ui.srvPop.hidden = true;
    if (state.ui.cidadesPop) state.ui.cidadesPop.hidden = true;
    if (state.ui.helpPop) state.ui.helpPop.hidden = true;
    fecharBusca();
    fecharNotif();
    if (estavaEditando) aplicarFiltros();
  }

  // ============================ STATUS / TOASTS / NOTIFICACOES ============================
  function atualizarStatus(txt) {
    if (!state.ui || !state.ui.status) return;
    const t = String(txt || '').trim();
    state.ui.status.hidden = !t;
    state.ui.status.textContent = t;
  }

  function flashStatus(txt) {
    atualizarStatus(txt);
    clearTimeout(flashStatus._t);
    flashStatus._t = setTimeout(() => atualizarStatus(''), 3200);
  }

  function toast(msg, opts) {
    opts = opts || {};
    const tipo = opts.tipo || (opts.sistema ? 'sistema' : 'usuario');
    const cat = opts.cat || tipo;
    if (!notifAtiva(cat)) return;
    if (state.ui && state.ui.toasts) {
      const el = document.createElement('div');
      el.className = 'sv-toast ' + tipo;
      el.innerHTML = '<div class="sv-toast-txt">' + esc(msg) + '</div>' +
        '<button class="sv-toast-x" type="button" aria-label="Fechar">' + ICON.close + '</button>';
      const fechar = () => { if (el.parentNode) el.parentNode.removeChild(el); };
      el.querySelector('.sv-toast-x').onclick = fechar;
      state.ui.toasts.appendChild(el);
      setTimeout(fechar, opts.ms || 5000);
    }
    registrarNotificacao(msg, tipo);
  }

  function registrarNotificacao(texto, tipo) {
    const t = tipo === 'sistema' || tipo === 'erro' ? tipo : 'usuario';
    state.notificacoes.unshift({
      id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      quando: Date.now(), tipo: t, texto: String(texto), lida: false
    });
    if (state.notificacoes.length > 100) state.notificacoes.length = 100;
    salvarNotificacoes();
    renderNotif();
  }

  function renderNotif() {
    if (!state.ui) return;
    const naoLidas = state.notificacoes.filter((n) => !n.lida).length;
    state.ui.notifN.hidden = !naoLidas;
    state.ui.notifN.textContent = String(naoLidas);
    const lista = state.notificacoes;
    const cfgAberto = !!state.notifCfgAberto;
    const cfg = state.notifCfg || NOTIF_CATS_PADRAO;
    const alerta = state.alertaRlnr;
    const piso = CONFIG.alertaRlnrMsPiso;
    const teto = CONFIG.alertaRlnrMsTeto;
    const pct = (ms) => ((ms - piso) / (teto - piso)) * 100;
    state.ui.notifPop.innerHTML =
      '<div class="sv-notif-hdr"><b>Notificações</b>' +
      '<button class="sv-btn-ghost" type="button" data-notif-cfg title="Escolher o que notificar">' + ICON.gear + '</button>' +
      '<button class="sv-btn-ghost" type="button" data-notif-clear>Limpar</button>' +
      '<button class="sv-btn-ghost" type="button" data-notif-close title="Fechar">' + ICON.close + '</button></div>' +
      (cfgAberto
        ? '<div class="sv-notif-cfg">' +
          '<div class="sv-notif-cfg-h">Mostrar notificações de:</div>' +
          NOTIF_CATS.map((c) =>
            '<label class="sv-notif-cfg-row"><input type="checkbox" data-notif-cat="' + c.id + '"' +
            (cfg[c.id] !== false ? ' checked' : '') + '>' +
            '<span class="sv-notif-cfg-txt"><b>' + esc(c.nome) + '</b><em>' + esc(c.desc) + '</em></span></label>'
          ).join('') +
          '<div class="sv-notif-cfg-sep"></div>' +
          '<div class="sv-alerta-row"><span class="sv-alerta-nome">Piscar religações</span>' +
          '<label class="sv-toggle" title="Desligado: a religação aparece só com o anel vermelho, sem piscar">' +
          '<input type="checkbox" data-alerta-on' + (alerta.on ? ' checked' : '') + '>' +
          '<span class="sv-switch"></span></label></div>' +
          (alerta.on
            ? '<div class="sv-alerta-vals"><span>perto de vencer <b id="sv-alerta-rapido">' + alerta.rapido + ' ms</b></span>' +
              '<span>longe de vencer <b id="sv-alerta-lento">' + alerta.lento + ' ms</b></span></div>' +
              '<div class="sv-dual">' +
              '<i class="sv-dual-tr"></i>' +
              '<i class="sv-dual-fill" id="sv-alerta-fill" style="left:' + pct(alerta.rapido) + '%;width:' +
              (pct(alerta.lento) - pct(alerta.rapido)) + '%"></i>' +
              '<input type="range" id="sv-alerta-min" data-alerta-ms="rapido" min="' + piso + '" max="' + teto +
              '" step="10" value="' + alerta.rapido + '" aria-label="Piscada mais rápida">' +
              '<input type="range" id="sv-alerta-max" data-alerta-ms="lento" min="' + piso + '" max="' + teto +
              '" step="10" value="' + alerta.lento + '" aria-label="Piscada mais lenta">' +
              '</div>'
            : '') +
          '</div>'
        : '') +
      '<div class="sv-notif-list">' +
      (lista.length ? lista.map((n) => {
        return '<div class="sv-notif-item ' + esc(n.tipo) + '">' +
          '<span class="sv-notif-dot"></span>' +
          '<div class="sv-notif-txt">' + esc(n.texto) +
          '<div class="sv-notif-when">' + fmtBR(new Date(n.quando)) + ' · ' +
          pad(new Date(n.quando).getHours()) + ':' + pad(new Date(n.quando).getMinutes()) + '</div></div></div>';
      }).join('') : '<div class="sv-notif-vazio">Sem notificações.</div>') +
      '</div>';
  }

  function marcarNotificacoesLidas() {
    let mudou = false;
    state.notificacoes.forEach((n) => { if (!n.lida) { n.lida = true; mudou = true; } });
    if (mudou) {
      salvarNotificacoes();
      renderNotif();
    }
  }

  function fecharNotif() {
    if (state.ui && state.ui.notifPop) state.ui.notifPop.hidden = true;
  }

  function limparNotificacoes() {
    state.notificacoes = [];
    salvarNotificacoes();
    renderNotif();
    flashStatus('Notificações limpas');
  }

  // ============================ PAINEL ============================
  function abrirPainel() {
    if (!state.ui) return;
    state.ui.panel.hidden = false;
    state.ui.fab.style.display = 'none';
    ['notifFab', 'helpFab', 'toolsFab'].forEach((k) => { if (state.ui[k]) state.ui[k].style.display = ''; });
    state.modo = true;
    aplicarModo();
    posicionarAlca();
  }

  function fecharPainel() {
    if (!state.ui) return;
    fecharBusca();
    if (state.tracoEdit) finalizarEdicaoTraco(false);
    state.ui.panel.hidden = true;
    state.ui.fab.style.display = 'none';
    ['notifFab', 'helpFab', 'toolsFab'].forEach((k) => { if (state.ui[k]) state.ui[k].style.display = 'none'; });
    state.modo = false;
    aplicarModo();
    state.grupoSelId = null;
    desenharGrupos();
    if (state.ui.alca) state.ui.alca.hidden = true;
    fecharPopup();
    if (state.ui.notifPop) state.ui.notifPop.hidden = true;
    if (state.ui.helpPop) state.ui.helpPop.hidden = true;
    toast('Painel fechado. Recarregue a página para reabrir.', { tipo: 'usuario' });
  }

  // ============================ REDIMENSIONAR PAINEL ============================
  function larguraMaxima() {
    return Math.min(960, Math.round(document.documentElement.clientWidth * 0.92));
  }

  // Mantem a alca de arraste colada na borda esquerda do painel.
  function posicionarAlca() {
    const ui = state.ui;
    if (!ui || !ui.alca) return;
    const largura = (ui.panel && ui.panel.offsetWidth) || state.largura || 420;
    ui.alca.style.right = Math.max(0, largura - 5) + 'px';
    ui.alca.hidden = !ui.panel || ui.panel.hidden;
  }

  function aplicarLargura(w, persistir) {
    const largura = Math.max(340, Math.min(larguraMaxima(), Math.round(Number(w) || 420)));
    state.largura = largura;
    if (state.ui && state.ui.panel) {
      state.ui.panel.style.width = largura + 'px';
      state.ui.panel.classList.toggle('compact', largura < 460);
    }
    const offsetFora = (largura + 20) + 'px';
    ['notifFab', 'helpFab', 'notifPop', 'helpPop'].forEach((k) => {
      if (state.ui && state.ui[k]) state.ui[k].style.right = offsetFora;
    });
    if (state.ui && state.ui.toolsFab) state.ui.toolsFab.style.right = (largura + 7) + 'px';
    posicionarAlca();
    if (persistir) salvarLargura();
    clearTimeout(instalarResize._t);
    instalarResize._t = setTimeout(() => {
      try { if (state.map && state.map.updateSize) state.map.updateSize(); } catch (e) { /* ignore */ }
    }, 120);
    return largura;
  }

  function instalarResize(shadow) {
    const alca = shadow.getElementById('sv-resize');
    if (!alca) return;
    let arrastando = false;
    alca.addEventListener('pointerdown', (ev) => {
      arrastando = true;
      try { alca.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      ev.preventDefault();
    });
    alca.addEventListener('pointermove', (ev) => {
      if (!arrastando) return;
      aplicarLargura(document.documentElement.clientWidth - ev.clientX, false);
    });
    const soltar = () => {
      if (!arrastando) return;
      arrastando = false;
      salvarLargura();
    };
    alca.addEventListener('pointerup', soltar);
    alca.addEventListener('pointercancel', soltar);
    alca.addEventListener('dblclick', () => aplicarLargura(420, true));
  }

  // ============================ GEOMETRIA AUXILIAR ============================
  function paraLonLat(ol, coord) {
    if (!coord) return coord;
    // Coordenadas ja em graus (alguns mapas/fixtures) nao devem ser reprojetadas.
    if (Math.abs(coord[0]) <= 180 && Math.abs(coord[1]) <= 90) return [coord[0], coord[1]];
    if (ol.proj && ol.proj.toLonLat) return ol.proj.toLonLat(coord);
    if (ol.proj && ol.proj.transform) return ol.proj.transform(coord, 'EPSG:3857', 'EPSG:4326');
    return coord;
  }

  function pontoDentro(lon, lat, anel) {
    let dentro = false;
    for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      const xi = anel[i][0];
      const yi = anel[i][1];
      const xj = anel[j][0];
      const yj = anel[j][1];
      const cruza = ((yi > lat) !== (yj > lat)) &&
        (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi);
      if (cruza) dentro = !dentro;
    }
    return dentro;
  }

  function projetarNoSegmento(lon, lat, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    let t = l2 ? ((lon - a[0]) * dx + (lat - a[1]) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = a[0] + t * dx;
    const py = a[1] + t * dy;
    return { d2: (lon - px) * (lon - px) + (lat - py) * (lat - py), lat: py };
  }

  function zonaDoPonto(lon, lat) {
    const pts = state.zonas;
    if (!pts || pts.length < 2) return '';
    if (!isFinite(lon) || !isFinite(lat)) return '';
    let melhor = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const r = projetarNoSegmento(lon, lat, pts[i], pts[i + 1]);
      if (!melhor || r.d2 < melhor.d2) melhor = r;
    }
    if (!melhor) return '';
    return lat >= melhor.lat ? 'norte' : 'sul';
  }

  function rotuloZona(z) {
    if (z === 'norte') return 'Norte';
    if (z === 'sul') return 'Sul';
    return '';
  }

  // ============================ ZONA NORTE / SUL ============================
  function desenharZona() {
    const ol = window.ol;
    if (!ol || !state.zonaFonte) return;
    state.zonaFonte.clear();
    const add = (pts, tmp) => {
      if (!pts || pts.length < 2) return;
      const coords = pts.map((p) => ol.proj.fromLonLat([p[0], p[1]]));
      const f = new ol.Feature({ geometry: new ol.geom.LineString(coords) });
      f.set('svTmp', !!tmp);
      state.zonaFonte.addFeature(f);
    };
    add(state.zonas, false);
    add(state.zonaTemp, true);
    if (state.tracoEdit && state.tracoEdit.tipo === 'zona') {
      const dr = state.tracoEdit.drag;
      state.zonas.forEach((p, k) => state.zonaFonte.addFeature(new ol.Feature({
        geometry: new ol.geom.Point(ol.proj.fromLonLat([p[0], p[1]])),
        svZonaHandle: true, svZonaHandleAtivo: !!(dr && dr.i === k)
      })));
    }
  }

  function alternarZona() {
    if (state.tracoEdit) finalizarEdicaoTraco(false);
    if (state.lacoAtivo) cancelarLaco();
    if (state.grupoAtivo) cancelarGrupo();
    if (state.zonaAtiva) return cancelarZona();
    state.zonaAtiva = true;
    state.zonaTemp = [];
    state.ui.zonaBtn.classList.add('on');
    if (state.map && state.map.getTargetElement) state.map.getTargetElement().style.cursor = 'crosshair';
    mostrarDrawbar('Divisão Norte / Sul', '#B45309', 'Clique para marcar os pontos da divisão. Conclua para salvar.');
    desenharZona();
    sincronizarChips();
  }

  function clicarZona(ev) {
    const ol = window.ol;
    const c = paraLonLat(ol, ev.coordinate);
    state.zonaTemp.push([c[0], c[1]]);
    desenharZona();
    atualizarHintDrawbar(state.zonaTemp.length + ' ponto(s) marcado(s)');
  }

  function finalizarZona() {
    if (state.zonaTemp.length < 2) {
      flashStatus('Marque pelo menos dois pontos para a divisão.');
      return;
    }
    state.zonas = state.zonaTemp.slice();
    state.zonaTemp = [];
    salvarZonas();
    cancelarZona();
    sincronizarChips();
    aplicarFiltros();
    toast('Divisão Norte/Sul salva.', { tipo: 'sistema' });
  }

  function cancelarZona() {
    state.zonaAtiva = false;
    state.zonaTemp = [];
    desenharZona();
    state.ui.zonaBtn.classList.remove('on');
    if (state.map && state.map.getTargetElement) state.map.getTargetElement().style.cursor = '';
    ocultarDrawbar();
    sincronizarChips();
  }

  function limparZona() {
    if (state.tracoEdit) finalizarEdicaoTraco(false);
    state.zonas = [];
    state.zonaTemp = [];
    state.zonaSel = '';
    salvarZonas();
    desenharZona();
    sincronizarChips();
    aplicarFiltros();
    toast('Divisão geográfica removida.', { tipo: 'usuario' });
  }

  // ============================ EDITAR TRAÇADO (LIQUIFY) ============================
  // Cada vértice do contorno vira uma alça; arrastar em cima move só aquele
  // vértice. Grupo desenhado à mão guarda um ponto a cada poucos pixels; ao
  // editar, o anel é simplificado antes, para sobrar só o contorno de verdade e
  // não virar um emaranhado de alças. Fora de uma alça o mapa rola normal.
  const TRACO_TOQUE = 14;    // tolerância para pegar um vértice, em pixels de tela
  const TRACO_DUPLO = 6;     // distância mínima de um vértice para criar ponto novo
  const TRACO_LINHA = 10;    // tolerância para criar ponto em cima da linha
  const TRACO_TOL = 5;       // tolerância da simplificação do anel, em pixels de tela

  function alvoDoTraco(tipo, id) {
    if (tipo === 'grupo') {
      const g = state.grupos.find((x) => x.id === id);
      if (!g) return null;
      return {
        tipo: 'grupo', id: g.id, nome: g.nome, cor: g.cor,
        pontos: () => g.pontos,
        definir: (pts) => { g.pontos = pts; },
        redesenhar: desenharGrupos,
        salvar: salvarGrupos,
        aplicar: () => { renderGrupos(); sincronizarChips(); }
      };
    }
    return {
      tipo: 'zona', id: null, nome: 'divisão', cor: '#5B6C7D',
      pontos: () => state.zonas,
      definir: (pts) => { state.zonas = pts; },
      redesenhar: desenharZona,
      salvar: salvarZonas,
      aplicar: () => { sincronizarChips(); aplicarFiltros(); }
    };
  }

  function copiarPontos(pts) { return pts.map((q) => [q[0], q[1]]); }

  function distPontoSegPx(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }

  // Ramer–Douglas–Peucker sobre uma lista de pixels; devolve os índices mantidos.
  function simplificarPx(px, tol) {
    const n = px.length;
    if (n <= 2) return px.map((_, i) => i);
    const manter = new Array(n).fill(false);
    manter[0] = manter[n - 1] = true;
    const pilha = [[0, n - 1]];
    while (pilha.length) {
      const [a, b] = pilha.pop();
      let melhor = 0, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const d = distPontoSegPx(px[i], px[a], px[b]);
        if (d > melhor) { melhor = d; idx = i; }
      }
      if (idx > 0 && melhor > tol) {
        manter[idx] = true;
        pilha.push([a, idx], [idx, b]);
      }
    }
    return px.map((_, i) => i).filter((i) => manter[i]);
  }

  // Simplifica em pixels de tela e volta para lon/lat. Nunca menos de um triângulo.
  function simplificarAnel(pontos, tolPx) {
    const ol = window.ol;
    if (!ol || !state.map || pontos.length < 4) return copiarPontos(pontos);
    const px = pontos.map((q) => state.map.getPixelFromCoordinate(ol.proj.fromLonLat(q)));
    const idx = simplificarPx(px, tolPx);
    if (idx.length < 3) return copiarPontos(pontos);
    return idx.map((i) => [pontos[i][0], pontos[i][1]]);
  }

  // Índice do vértice mais próximo do pixel p.
  function verticeMaisProximoPx(p, px) {
    let melhor = Infinity, idx = 0;
    for (let i = 0; i < px.length; i++) {
      const d = Math.hypot(p[0] - px[i][0], p[1] - px[i][1]);
      if (d < melhor) { melhor = d; idx = i; }
    }
    return { i: idx, d: melhor };
  }

  function iniciarEdicaoTraco(tipo, id) {
    if (state.tracoEdit) {
      const mesmo = state.tracoEdit.tipo === tipo && state.tracoEdit.id === id;
      finalizarEdicaoTraco(false);
      if (mesmo) return;
    }
    const alvo = alvoDoTraco(tipo, id);
    if (!alvo || alvo.pontos().length < 2) return;
    if (state.zonaAtiva) cancelarZona();
    if (state.lacoAtivo) cancelarLaco();
    if (state.grupoAtivo) cancelarGrupo();
    const ol = window.ol;
    if (!ol || !state.map) return;
    const viewport = state.map.getViewport ? state.map.getViewport() : null;
    if (!viewport) return;

    const fechado = alvo.tipo === 'grupo';
    const orig = copiarPontos(alvo.pontos());
    // Limpa o anel do grupo antes de editar (a divisão fica como está).
    if (fechado) alvo.definir(simplificarAnel(orig, TRACO_TOL));

    const d = {
      tipo: alvo.tipo, id: alvo.id, alvo: alvo, fechado: fechado, handlers: null,
      drag: null, orig: orig, zoomDbl: []
    };
    state.tracoEdit = d;
    // O duplo clique cria ponto, então o zoom por duplo clique fica desligado
    // só enquanto a edição está aberta.
    try {
      const interacoes = state.map.getInteractions ? state.map.getInteractions() : null;
      if (interacoes && interacoes.forEach && ol.interaction && ol.interaction.DoubleClickZoom) {
        interacoes.forEach((i) => {
          if (i instanceof ol.interaction.DoubleClickZoom && i.getActive()) {
            i.setActive(false);
            d.zoomDbl.push(i);
          }
        });
      }
    } catch (e) { /* ignore */ }
    // Não desativa as interações: fora de uma alça o mapa rola e dá zoom normal.
    const px = (ev) => {
      const r = viewport.getBoundingClientRect();
      return [ev.clientX - r.left, ev.clientY - r.top];
    };
    const pontosPx = () => alvo.pontos().map((q) => state.map.getPixelFromCoordinate(ol.proj.fromLonLat(q)));
    const down = (ev) => {
      if (state.tracoEdit !== d || d.drag) return;
      if (ev.button != null && ev.button !== 0) return;
      const p = px(ev);
      const pts = alvo.pontos();
      if (pts.length < 2) return;
      const v = verticeMaisProximoPx(p, pontosPx());
      if (v.d > TRACO_TOQUE) return; // fora de uma alça: a câmera move
      d.drag = { i: v.i, antes: [pts[v.i][0], pts[v.i][1]] };
      viewport.style.cursor = 'grabbing';
      try { viewport.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      try { ev.stopPropagation(); ev.preventDefault(); } catch (e) { /* ignore */ }
      alvo.redesenhar();
    };
    const move = (ev) => {
      if (state.tracoEdit !== d || !d.drag) return;
      const c = lonLatDoPixel(px(ev));
      const i = d.drag.i;
      alvo.definir(alvo.pontos().map((q, k) => (k === i ? [c[0], c[1]] : q)));
      alvo.redesenhar();
      try { ev.stopPropagation(); ev.preventDefault(); } catch (e) { /* ignore */ }
    };
    const up = () => {
      if (state.tracoEdit !== d || !d.drag) return;
      d.drag = null;
      viewport.style.cursor = '';
      alvo.salvar();
      alvo.redesenhar();
      alvo.aplicar();
    };
    const cancel = () => {
      if (state.tracoEdit !== d || !d.drag) return;
      const i = d.drag.i;
      alvo.definir(alvo.pontos().map((q, k) => (k === i ? d.drag.antes : q)));
      d.drag = null;
      viewport.style.cursor = '';
      alvo.redesenhar();
    };
    // Duplo clique na linha cria um ponto; o botão direito em cima de um ponto
    // apaga. A edição continua aberta depois das duas ações.
    const aplicarPontos = (novos) => {
      alvo.definir(novos);
      alvo.salvar();
      alvo.redesenhar();
      alvo.aplicar();
    };
    const dbl = (ev) => {
      if (state.tracoEdit !== d || d.drag) return;
      const pts = alvo.pontos();
      if (pts.length < 2) return;
      const p = px(ev);
      const pixels = pontosPx();
      if (verticeMaisProximoPx(p, pixels).d <= TRACO_DUPLO) return; // não duplica em cima de alça
      const n = pts.length;
      const segs = fechado ? n : n - 1;
      let melhor = Infinity, idx = -1;
      for (let i = 0; i < segs; i++) {
        const dist = distPontoSegPx(p, pixels[i], pixels[(i + 1) % n]);
        if (dist < melhor) { melhor = dist; idx = i; }
      }
      if (idx < 0 || melhor > TRACO_LINHA) return;
      const c = lonLatDoPixel(p);
      const novos = pts.slice();
      novos.splice(idx + 1, 0, [c[0], c[1]]);
      aplicarPontos(novos);
      try { ev.preventDefault(); ev.stopPropagation(); } catch (e) { /* ignore */ }
    };
    const ctx = (ev) => {
      if (state.tracoEdit !== d || d.drag) return;
      const pts = alvo.pontos();
      if (pts.length <= (fechado ? 3 : 2)) return;
      const v = verticeMaisProximoPx(px(ev), pontosPx());
      if (v.d > TRACO_TOQUE) return;
      const novos = pts.slice();
      novos.splice(v.i, 1);
      aplicarPontos(novos);
      try { ev.preventDefault(); ev.stopPropagation(); } catch (e) { /* ignore */ }
    };
    d.handlers = { down: down, move: move, up: up, cancel: cancel, dbl: dbl, ctx: ctx };
    // Captura: pegar a alça interrompe o mapa antes do pan do OpenLayers; fora
    // dela o evento segue seu curso e a câmera anda.
    viewport.addEventListener('pointerdown', down, true);
    viewport.addEventListener('pointermove', move, true);
    viewport.addEventListener('pointerup', up, true);
    viewport.addEventListener('pointercancel', cancel, true);
    viewport.addEventListener('dblclick', dbl, true);
    viewport.addEventListener('contextmenu', ctx, true);
    alvo.redesenhar();
    mostrarDrawbar('Editar ' + (alvo.tipo === 'grupo' ? 'grupo · ' + alvo.nome : 'divisão'),
      alvo.cor, 'Arraste um ponto para ajustar. Duplo clique na linha cria ponto; botão direito no ponto apaga.');
    alvo.aplicar();
  }

  function finalizarEdicaoTraco(reverter) {
    const d = state.tracoEdit;
    if (!d) return;
    state.tracoEdit = null;
    const viewport = state.map && state.map.getViewport ? state.map.getViewport() : null;
    if (viewport && d.handlers) {
      viewport.removeEventListener('pointerdown', d.handlers.down, true);
      viewport.removeEventListener('pointermove', d.handlers.move, true);
      viewport.removeEventListener('pointerup', d.handlers.up, true);
      viewport.removeEventListener('pointercancel', d.handlers.cancel, true);
      viewport.removeEventListener('dblclick', d.handlers.dbl, true);
      viewport.removeEventListener('contextmenu', d.handlers.ctx, true);
    }
    (d.zoomDbl || []).forEach((i) => {
      try { if (i && i.setActive) i.setActive(true); } catch (e) { /* ignore */ }
    });
    if (viewport) { viewport.style.cursor = ''; viewport.style.touchAction = ''; }
    if (reverter) d.alvo.definir(d.orig);
    d.alvo.salvar();
    d.alvo.redesenhar();
    ocultarDrawbar();
    d.alvo.aplicar();
    if (reverter) toast('Edição de ' + d.alvo.nome + ' cancelada.', { tipo: 'usuario' });
  }

  // ============================ GRUPOS DE SEPARACAO ============================
  // Cada grupo é um poligono fechado desenhado pelo usuario. A separacao
  // (botao "Separar serviços") usa os filtros ativos e só serviços sem equipe.
  // Mesmos filtros da camada do mapa: a contagem do grupo tem que bater com os
  // marcadores visíveis.
  function servicosDoGrupo(g) {
    const ocultosLote = docsLoteOculto();
    return servicosFiltrados().filter((s) => {
      if (s.equipe) return false;
      if (!passaNaCamada(s, ocultosLote)) return false;
      return pontoDentro(s.lon, s.lat, g.pontos);
    });
  }

  function corGrupoLivre() {
    const usadas = new Set(state.grupos.map((g) => g.cor));
    return GRUPO_CORES.find((c) => !usadas.has(c)) || GRUPO_CORES[state.grupos.length % GRUPO_CORES.length];
  }

  function centroide(pontos) {
    let x = 0, y = 0;
    pontos.forEach((p) => { x += p[0]; y += p[1]; });
    return [x / pontos.length, y / pontos.length];
  }

  function hexAlpha(hex, a) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return hex;
    return 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',' + a + ')';
  }

  // Rotulo fora do poligono: acima da borda de cima, centralizado no grupo.
  function rotuloFora(pontos) {
    let minLat = Infinity, maxLat = -Infinity;
    pontos.forEach((p) => { if (p[1] < minLat) minLat = p[1]; if (p[1] > maxLat) maxLat = p[1]; });
    const c = centroide(pontos);
    return [c[0], maxLat + Math.max((maxLat - minLat) * 0.04, 0.0003)];
  }

  function estilizarGrupo(f) {
    const ol = window.ol;
    const cor = f.get('svGrupoCor') || '#7c3aed';
    if (f.get('svGrupoHandle')) {
      if (!ol.style.Circle) return new ol.style.Style({});
      const ativo = f.get('svGrupoHandleAtivo');
      return new ol.style.Style({
        image: new ol.style.Circle({
          radius: ativo ? 6 : 4,
          fill: new ol.style.Fill({ color: ativo ? cor : '#fff' }),
          stroke: new ol.style.Stroke({ color: cor, width: 2 })
        })
      });
    }
    if (f.get('svGrupoRotulo')) {
      return new ol.style.Style({
        text: new ol.style.Text({
          text: f.get('svGrupoNome') || '', font: '600 11px sans-serif',
          textAlign: 'center', textBaseline: 'bottom',
          fill: new ol.style.Fill({ color: cor }),
          stroke: new ol.style.Stroke({ color: '#fff', width: 3 })
        })
      });
    }
    return new ol.style.Style({
      // Colapsado mostra só a borda; o overlay colorido aparece com o cartão aberto.
      fill: f.get('svGrupoOverlay') ? new ol.style.Fill({ color: hexAlpha(cor, 0.18) }) : undefined,
      stroke: new ol.style.Stroke({
        color: cor, width: 2.5, lineDash: f.get('svGrupoTmp') ? [8, 6] : undefined
      })
    });
  }

  function desenharGrupos() {
    const ol = window.ol;
    if (!ol || !state.grupoFonte) return;
    state.grupoFonte.clear();
    const add = (pontos, cor, nome, tmp, overlay) => {
      if (!pontos || pontos.length < 3) return;
      const coords = pontos.map((p) => ol.proj.fromLonLat([p[0], p[1]]));
      coords.push(coords[0]); // fecha o anel
      const f = new ol.Feature({
        geometry: new ol.geom.Polygon([coords]),
        svGrupoTmp: !!tmp, svGrupoOverlay: !!overlay, svGrupoCor: cor, svGrupoNome: nome || ''
      });
      state.grupoFonte.addFeature(f);
      if (!overlay) return;
      const r = new ol.Feature({
        geometry: new ol.geom.Point(ol.proj.fromLonLat(rotuloFora(pontos))),
        svGrupoRotulo: true, svGrupoCor: cor, svGrupoNome: nome || ''
      });
      state.grupoFonte.addFeature(r);
    };
    state.grupos.filter(grupoVisivel).forEach((g) => {
      // Enquanto redesenha, o contorno antigo sai de cena e fica só o traço novo.
      if (!(state.grupoAtivo && state.grupoEditId === g.id)) {
        const emEdicao = state.tracoEdit && state.tracoEdit.tipo === 'grupo' && state.tracoEdit.id === g.id;
        add(g.pontos, g.cor, g.nome, false, emEdicao || g.id === state.grupoSelId);
        if (emEdicao) {
          // Uma alça por vértice; a que está sendo arrastada fica destacada.
          const dr = state.tracoEdit.drag;
          g.pontos.forEach((p, k) => state.grupoFonte.addFeature(new ol.Feature({
            geometry: new ol.geom.Point(ol.proj.fromLonLat([p[0], p[1]])),
            svGrupoHandle: true, svGrupoHandleAtivo: !!(dr && dr.i === k), svGrupoCor: g.cor
          })));
        }
      }
    });
    if (state.grupoTemp.length >= 3) add(state.grupoTemp, '#B45309', 'novo grupo', true, true);
  }

  function alternarVistaGrupo(id) {
    if (state.tracoEdit && state.tracoEdit.tipo === 'grupo') finalizarEdicaoTraco(false);
    state.grupoSelId = state.grupoSelId === id ? null : id;
    desenharGrupos();
    renderGrupos();
  }

  function renderGrupos() {
    if (!state.ui || !state.ui.grupoWrap) return;
    const grupos = state.grupos.filter(grupoVisivel);
    if (state.ui.grupoSec) state.ui.grupoSec.hidden = !grupos.length;
    if (state.ui.grupoN) state.ui.grupoN.textContent = String(grupos.length);
    const alvo = state.ui.grupoWrap;
    if (!grupos.length) {
      alvo.innerHTML = '';
    } else {
      alvo.innerHTML = grupos.map((g) => {
        const aberto = g.id === state.grupoSelId;
        const n = aberto ? servicosDoGrupo(g).length : 0;
        return '<div class="sv-grupo' + (aberto ? ' on' : '') + '" data-grupo="' + esc(g.id) + '">' +
          '<div class="sv-grupo-top">' +
          '<span class="sv-grupo-dot" style="background:' + g.cor + '"></span>' +
          '<span class="sv-grupo-nome">' + esc(g.nome) + (aberto ? '<em>' + n + ' sem equipe</em>' : '') + '</span>' +
          (aberto
            ? '<button type="button" class="sv-mini" data-grupo-renomear="' + esc(g.id) + '" ' +
              'title="Renomear o grupo">' + ICON.name + '</button>' +
              '<button type="button" class="sv-mini" data-grupo-move="' + esc(g.id) + '" ' +
              'title="Ajustar o contorno arrastando a linha no mapa">' + ICON.move + '</button>' +
              '<button type="button" class="sv-mini" data-grupo-edit="' + esc(g.id) + '" ' +
              'title="Redesenhar o contorno">' + ICON.pencil + '</button>' +
              '<button type="button" class="sv-mini danger" data-grupo-del="' + esc(g.id) + '" ' +
              'title="Excluir o grupo">' + ICON.trash + '</button>'
            : '') +
          '</div>' +
          (aberto
            ? '<button type="button" class="sv-grupo-sep" data-grupo-sep="' + esc(g.id) + '"' +
              (n ? '' : ' disabled') + '>Separar serviços' + (n ? ' (' + n + ')' : '') + '</button>'
            : '') +
          '</div>';
      }).join('');
    }
  }

  function alternarGrupo(id) {
    if (state.tracoEdit) finalizarEdicaoTraco(false);
    if (state.lacoAtivo) cancelarLaco();
    if (state.zonaAtiva) cancelarZona();
    if (state.grupoAtivo) return cancelarGrupo();
    const g = id ? state.grupos.find((x) => x.id === id) : null;
    if (id && !g) return;
    state.grupoAtivo = true;
    state.grupoEditId = g ? g.id : null;
    state.grupoSelId = null;
    state.grupoTemp = [];
    iniciarDesenhoGrupo();
    if (state.ui && state.ui.grupoBtn) state.ui.grupoBtn.classList.add('on');
    desenharGrupos();
    sincronizarChips();
  }

  // Desenho livre do contorno, no mesmo esquema do laço: arrasta e solta.
  function iniciarDesenhoGrupo() {
    const ol = window.ol;
    if (!ol || !state.map) return;
    const viewport = state.map.getViewport ? state.map.getViewport() : null;
    if (!viewport) return;
    const px = (ev) => {
      const r = viewport.getBoundingClientRect();
      return [ev.clientX - r.left, ev.clientY - r.top];
    };
    const d = { interacoesOff: [], handlers: null, arrastando: false, ultimo: null };
    state.grupoDraw = d;
    desativarInteracoes(d);
    viewport.style.cursor = 'crosshair';
    viewport.style.touchAction = 'none';
    const down = (ev) => {
      if (state.grupoDraw !== d || d.arrastando) return;
      if (ev.button != null && ev.button !== 0) return;
      const p = px(ev);
      d.arrastando = true;
      d.ultimo = p;
      state.grupoTemp = [lonLatDoPixel(p)];
      try { viewport.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      try { ev.preventDefault(); } catch (e) { /* ignore */ }
      desenharGrupos();
    };
    const move = (ev) => {
      if (state.grupoDraw !== d || !d.arrastando) return;
      const p = px(ev);
      if (Math.hypot(p[0] - d.ultimo[0], p[1] - d.ultimo[1]) >= 4) {
        d.ultimo = p;
        state.grupoTemp.push(lonLatDoPixel(p));
        desenharGrupos();
      }
      try { ev.preventDefault(); } catch (e) { /* ignore */ }
    };
    const up = (ev) => {
      if (state.grupoDraw !== d || !d.arrastando) return;
      d.arrastando = false;
      const p = px(ev);
      if (Math.hypot(p[0] - d.ultimo[0], p[1] - d.ultimo[1]) >= 2) {
        state.grupoTemp.push(lonLatDoPixel(p));
        desenharGrupos();
      }
      finalizarGrupo();
    };
    const cancel = () => {
      if (state.grupoDraw === d && d.arrastando) {
        d.arrastando = false;
        cancelarGrupo();
      }
    };
    d.handlers = { down: down, move: move, up: up, cancel: cancel };
    viewport.addEventListener('pointerdown', down);
    viewport.addEventListener('pointermove', move);
    viewport.addEventListener('pointerup', up);
    viewport.addEventListener('pointercancel', cancel);
  }

  function pararDesenhoGrupo() {
    const d = state.grupoDraw;
    if (!d) return;
    const viewport = state.map && state.map.getViewport ? state.map.getViewport() : null;
    if (viewport && d.handlers) {
      viewport.removeEventListener('pointerdown', d.handlers.down);
      viewport.removeEventListener('pointermove', d.handlers.move);
      viewport.removeEventListener('pointerup', d.handlers.up);
      viewport.removeEventListener('pointercancel', d.handlers.cancel);
    }
    reativarInteracoes(d);
    if (viewport) {
      viewport.style.cursor = '';
      viewport.style.touchAction = '';
    }
    state.grupoDraw = null;
  }

  function finalizarGrupo() {
    if (state.grupoTemp.length < 3) {
      flashStatus('Desenhe um contorno fechado para criar o grupo.');
      cancelarGrupo();
      return;
    }
    pararDesenhoGrupo();
    const editando = state.grupoEditId ? state.grupos.find((g) => g.id === state.grupoEditId) : null;
    const sugestao = editando ? editando.nome : ('Grupo ' + (state.grupos.length + 1));
    let nome;
    try { nome = prompt('Nome do grupo:', sugestao); } catch (e) { nome = sugestao; }
    if (nome == null) { cancelarGrupo(); return; } // cancelou o prompt
    nome = String(nome).trim().slice(0, 40) || sugestao;
    const pontos = state.grupoTemp.map((p) => p.slice());
    if (editando) {
      editando.nome = nome;
      editando.pontos = pontos;
    } else {
      const novo = {
        id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        nome: nome, cor: corGrupoLivre(), pontos: pontos
      };
      state.grupos.push(novo);
    }
    salvarGrupos();
    cancelarGrupo();
    toast('Grupo "' + nome + '" salvo.', { tipo: 'sistema' });
  }

  function cancelarGrupo() {
    pararDesenhoGrupo();
    state.grupoFimTs = Date.now();
    state.grupoAtivo = false;
    state.grupoEditId = null;
    state.grupoTemp = [];
    desenharGrupos();
    if (state.ui && state.ui.grupoBtn) state.ui.grupoBtn.classList.remove('on');
    sincronizarChips();
  }

  function renomearGrupo(id) {
    const g = state.grupos.find((x) => x.id === id);
    if (!g) return;
    let nome;
    try { nome = prompt('Nome do grupo:', g.nome); } catch (e) { nome = null; }
    if (nome == null) return;
    nome = String(nome).trim().slice(0, 40);
    if (!nome || nome === g.nome) return;
    g.nome = nome;
    if (state.tracoEdit && state.tracoEdit.tipo === 'grupo' && state.tracoEdit.id === id) {
      state.tracoEdit.alvo.nome = nome;
    }
    salvarGrupos();
    renderGrupos();
    desenharGrupos();
    toast('Grupo renomeado para "' + nome + '".', { tipo: 'sistema' });
  }

  function excluirGrupo(id) {
    if (state.tracoEdit && state.tracoEdit.tipo === 'grupo' && state.tracoEdit.id === id) {
      finalizarEdicaoTraco(true);
    }
    const g = state.grupos.find((x) => x.id === id);
    if (!g) return;
    let ok = true;
    try { ok = confirm('Excluir o grupo "' + g.nome + '"?'); } catch (e) { ok = true; }
    if (!ok) return;
    state.grupos = state.grupos.filter((x) => x.id !== id);
    if (state.grupoSelId === id) state.grupoSelId = null;
    salvarGrupos();
    desenharGrupos();
    sincronizarChips();
    toast('Grupo excluído.', { tipo: 'usuario' });
  }

  // Cria (ou atualiza) o lote do grupo com os serviços filtrados e sem equipe
  // que caem dentro do polígono. Um grupo mantém um lote por corte: mudar o
  // corte e separar de novo cria outro lote, sem apagar o anterior.
  function separarGrupo(id) {
    const g = state.grupos.find((x) => x.id === id);
    if (!g) return;
    const docs = servicosDoGrupo(g).map((s) => String(s.doc));
    if (!docs.length) {
      toast('Nenhum serviço sem equipe dentro do grupo "' + g.nome + '".', { tipo: 'usuario' });
      return;
    }
    const origem = 'grupo:' + g.id + ':' + fmtBR(new Date(state.dataCorte));
    let lote = state.lotes.find((l) => l.origem === origem);
    if (!lote) {
      // Lote antigo sem o corte na chave: adota só se tiver os mesmos serviços.
      const legado = state.lotes.find((l) => l.origem === 'grupo:' + g.id);
      if (legado && legado.docs.length === docs.length &&
        docs.every((d) => legado.docs.indexOf(d) !== -1)) {
        lote = legado;
        lote.origem = origem;
      }
    }
    let novo = false;
    if (lote) {
      const ordem = {};
      docs.forEach((d) => { if (lote.ordem && lote.ordem[d]) ordem[d] = lote.ordem[d]; });
      lote.nome = g.nome;
      lote.docs = docs;
      lote.ordem = ordem;
    } else {
      lote = {
        id: 'lg' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        nome: g.nome, docs: docs, ordem: {}, origem: origem,
        equipe: 'sem', auto: false, ignorados: [], origemDia: {}
      };
      state.lotes.push(lote);
      novo = true;
    }
    state.loteAtivo = lote.id;
    salvarLotes();
    sincronizarLotes();
    renderTally();
    renderLista();
    desenharMapa();
    atualizarRotaLote();
    toast('Lote "' + g.nome + '" ' + (novo ? 'criado' : 'atualizado') +
      ' com ' + docs.length + ' serviço(s).', { tipo: 'sistema', cat: 'lotes' });
  }

  // ============================ LACO (POLIGONO) ============================
  function mostrarDrawbar(titulo, cor, hint) {
    if (!state.ui) return;
    state.ui.drawbar.hidden = false;
    state.ui.drawTitle.textContent = titulo;
    state.ui.drawDot.style.background = cor;
    state.ui.drawHint.textContent = hint || '';
  }

  function atualizarHintDrawbar(txt) {
    if (state.ui) state.ui.drawHint.textContent = txt;
  }

  function ocultarDrawbar() {
    if (state.ui) state.ui.drawbar.hidden = true;
  }

  function iniciarLaco() {
    if (state.tracoEdit) finalizarEdicaoTraco(false);
    if (state.zonaAtiva) cancelarZona();
    if (state.grupoAtivo) cancelarGrupo();
    if (state.lacoPendente) fecharPerguntaLaco();
    if (state.lacoAtivo) return cancelarLaco();
    const ol = window.ol;
    if (!ol || !state.map) return;
    const viewport = state.map.getViewport ? state.map.getViewport() : null;
    if (!viewport) return;
    state.lacoAtivo = true;
    state.laco = {
      pts: [], pixels: [], cursor: null, arrastando: false, pointerId: null,
      source: new ol.source.Vector(), layer: null, interacoesOff: [], handlers: null
    };
    state.laco.layer = new ol.layer.Vector({
      name: 'sv-laco', source: state.laco.source, zIndex: 1210,
      style: (f) => {
        const tipo = f.get('svLacoTipo');
        if (tipo === 'cursor') {
          return new ol.style.Style({
            image: new ol.style.Circle({
              radius: 5, fill: new ol.style.Fill({ color: '#E58019' }),
              stroke: new ol.style.Stroke({ color: '#ffffff', width: 2 })
            })
          });
        }
        if (tipo === 'area') {
          return new ol.style.Style({
            stroke: new ol.style.Stroke({ color: '#E58019', width: 2.5 }),
            fill: new ol.style.Fill({ color: 'rgba(229,128,25,.28)' })
          });
        }
        return new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#E58019', width: 2.5 }) });
      }
    });
    state.map.addLayer(state.laco.layer);
    state.ui.lacoBtn.classList.add('on');
    viewport.style.cursor = 'crosshair';
    viewport.style.touchAction = 'none';
    desativarInteracoes(state.laco);

    const px = (ev) => {
      const r = viewport.getBoundingClientRect();
      return [ev.clientX - r.left, ev.clientY - r.top];
    };
    const down = (ev) => {
      if (!state.laco || state.laco.arrastando) return;
      if (ev.button != null && ev.button !== 0) return;
      const p = px(ev);
      state.laco.arrastando = true;
      state.laco.pointerId = ev.pointerId;
      state.laco.pixels = [p];
      state.laco.cursor = p;
      state.laco.pts = [lonLatDoPixel(p)];
      try { viewport.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      try { ev.preventDefault(); } catch (e) { /* ignore */ }
      desenharLaco();
    };
    const move = (ev) => {
      if (!state.laco || !state.laco.arrastando) return;
      const p = px(ev);
      const ult = state.laco.pixels[state.laco.pixels.length - 1] || p;
      state.laco.cursor = p;
      if (Math.hypot(p[0] - ult[0], p[1] - ult[1]) >= 4) {
        state.laco.pixels.push(p);
        state.laco.pts.push(lonLatDoPixel(p));
      }
      try { ev.preventDefault(); } catch (e) { /* ignore */ }
      desenharLaco();
    };
    const up = (ev) => {
      if (!state.laco || !state.laco.arrastando) return;
      state.laco.arrastando = false;
      const p = px(ev);
      const ult = state.laco.pixels[state.laco.pixels.length - 1];
      if (!ult || Math.hypot(p[0] - ult[0], p[1] - ult[1]) >= 2) {
        state.laco.pixels.push(p);
        state.laco.pts.push(lonLatDoPixel(p));
      }
      state.laco.cursor = null;
      finalizarLaco();
    };
    const cancel = () => {
      if (state.laco && state.laco.arrastando) {
        state.laco.arrastando = false;
        cancelarLaco();
      }
    };
    state.laco.handlers = { down: down, move: move, up: up, cancel: cancel };
    viewport.addEventListener('pointerdown', down);
    viewport.addEventListener('pointermove', move);
    viewport.addEventListener('pointerup', up);
    viewport.addEventListener('pointercancel', cancel);

    fecharPops();
    sincronizarChips();
  }

  function lonLatDoPixel(p) {
    const ol = window.ol;
    const c = state.map.getCoordinateFromPixel(p);
    const ll = paraLonLat(ol, c);
    return [ll[0], ll[1]];
  }

  function desativarInteracoes(alvo) {
    if (!state.map || !state.map.getInteractions || !alvo) return;
    try {
      state.map.getInteractions().forEach((i) => {
        if (i && i.getActive && i.getActive()) {
          i.setActive(false);
          alvo.interacoesOff.push(i);
        }
      });
    } catch (e) { /* ignore */ }
  }

  function reativarInteracoes(alvo) {
    if (!alvo) return;
    alvo.interacoesOff.forEach((i) => {
      try { if (i && i.setActive) i.setActive(true); } catch (e) { /* ignore */ }
    });
    alvo.interacoesOff = [];
  }

  function desenharLaco() {
    const ol = window.ol;
    if (!state.laco || !state.laco.source) return;
    const src = state.laco.source;
    src.clear();
    const pts = state.laco.pts;
    if (pts.length >= 2) {
      const coords = pts.map((p) => ol.proj.fromLonLat([p[0], p[1]]));
      if (pts.length >= 3 && ol.geom.Polygon) {
        src.addFeature(new ol.Feature({
          geometry: new ol.geom.Polygon([coords.concat([coords[0]])]),
          svLacoTipo: 'area'
        }));
      } else {
        src.addFeature(new ol.Feature({
          geometry: new ol.geom.LineString(coords),
          svLacoTipo: 'linha'
        }));
      }
    }
    if (state.laco.cursor) {
      const c = lonLatDoPixel(state.laco.cursor);
      src.addFeature(new ol.Feature({
        geometry: new ol.geom.Point(ol.proj.fromLonLat([c[0], c[1]])),
        svLacoTipo: 'cursor'
      }));
    }
  }

  function finalizarLaco() {
    if (!state.laco) return;
    const pts = state.laco.pts;
    state.lacoFimTs = Date.now();
    if (pts.length < 3) {
      flashStatus('Desenhe um laço fechado para selecionar os serviços.');
      cancelarLaco();
      return;
    }
    const ocultosLote = docsLoteOculto();
    const dentro = servicosFiltrados().filter((s) => {
      if (s.equipe) return false;
      if (!passaNaCamada(s, ocultosLote)) return false;
      return pontoDentro(s.lon, s.lat, pts);
    });
    cancelarLaco();
    if (!dentro.length) {
      toast('Nenhum serviço sem equipe dentro do laço.', { tipo: 'usuario' });
      return;
    }

    // Serviços sem equipe podem já ter sido colocados em um lote manual.
    // Antes de montar o novo lote, pergunta o que fazer com eles.
    const lotePorDoc = new Map();
    (state.lotes || []).forEach((l) => {
      (l.docs || []).forEach((doc) => {
        const d = String(doc);
        if (!lotePorDoc.has(d)) lotePorDoc.set(d, l);
      });
    });
    const livres = [];
    const repetidos = [];
    const porLote = new Map();
    dentro.forEach((s) => {
      const l = lotePorDoc.get(String(s.doc));
      if (!l) { livres.push(s); return; }
      repetidos.push(s);
      const item = porLote.get(l.id) || { nome: l.nome || 'Lote', qtd: 0 };
      item.qtd += 1;
      porLote.set(l.id, item);
    });

    if (!repetidos.length) {
      abrirWorkbench(dentro.map((s) => s.doc), null);
      toast(dentro.length + ' serviço(s) selecionado(s) pelo laço.', { tipo: 'sistema' });
      return;
    }

    state.lacoPendente = {
      livres: livres.map((s) => s.doc),
      repetidos: repetidos.map((s) => s.doc),
      todos: dentro.map((s) => s.doc),
      lotes: Array.from(porLote.values()).sort((a, b) => b.qtd - a.qtd)
    };
    abrirPerguntaLaco();
  }

  function abrirPerguntaLaco() {
    const p = state.lacoPendente;
    if (!p || !state.ui || !state.ui.lacoAsk) return;
    const n = p.repetidos.length;
    state.ui.lacoAskTxt.textContent = (n === 1
      ? '1 dos ' + p.todos.length + ' serviços do laço já está em outro lote. Deseja incluí-lo também no novo lote?'
      : n + ' dos ' + p.todos.length + ' serviços do laço já estão em outros lotes. Deseja incluí-los também no novo lote?');
    state.ui.lacoAskLotes.innerHTML = p.lotes.map((l) =>
      '<span>' + esc(l.nome) + '<em>' + l.qtd + (l.qtd === 1 ? ' serviço' : ' serviços') + '</em></span>'
    ).join('');
    state.ui.lacoAskTodos.textContent = 'Adicionar todos (' + p.todos.length + ')';
    state.ui.lacoAskIgn.textContent = 'Ignorar ' + n + ' já em lote';
    state.ui.lacoAsk.hidden = false;
    try { state.ui.lacoAskTodos.focus(); } catch (e) { /* ignore */ }
  }

  function fecharPerguntaLaco() {
    state.lacoPendente = null;
    if (state.ui && state.ui.lacoAsk) state.ui.lacoAsk.hidden = true;
  }

  function responderLacoEmLote(acao) {
    const p = state.lacoPendente;
    fecharPerguntaLaco();
    if (!p || acao === 'cancelar') return;
    if (acao === 'todos') {
      abrirWorkbench(p.todos, null);
      toast(p.todos.length + ' serviço(s) no novo lote, incluindo os que já estavam em outros lotes.', { tipo: 'sistema' });
      return;
    }
    if (acao === 'ignorar') {
      if (!p.livres.length) {
        toast('Todos os serviços do laço já estavam em outro lote. Nada foi adicionado.', { tipo: 'usuario' });
        return;
      }
      abrirWorkbench(p.livres, null);
      toast(p.livres.length + ' serviço(s) novo(s) no lote; ' + p.repetidos.length + ' que já estavam em outro lote ficaram de fora.', { tipo: 'sistema' });
    }
  }

  function cancelarLaco() {
    const laco = state.laco;
    if (state.map && state.map.getViewport) {
      const vp = state.map.getViewport();
      if (laco && laco.handlers) {
        vp.removeEventListener('pointerdown', laco.handlers.down);
        vp.removeEventListener('pointermove', laco.handlers.move);
        vp.removeEventListener('pointerup', laco.handlers.up);
        vp.removeEventListener('pointercancel', laco.handlers.cancel);
      }
      if (vp) {
        vp.style.cursor = '';
        vp.style.touchAction = '';
      }
    }
    reativarInteracoes(state.laco);
    if (laco && laco.layer && state.map) {
      try { state.map.removeLayer(laco.layer); } catch (e) { /* ignore */ }
    }
    state.laco = null;
    state.lacoAtivo = false;
    if (state.ui) state.ui.lacoBtn.classList.remove('on');
    sincronizarChips();
  }

  function escutarEscLaco(ev) {
    if (ev.key !== 'Escape') return;
    if (state.lacoPendente) { fecharPerguntaLaco(); return; }
    if (state.lacoAtivo) { cancelarLaco(); return; }
    if (state.zonaAtiva) { cancelarZona(); return; }
    if (state.tracoEdit) { finalizarEdicaoTraco(true); return; }
    if (state.grupoAtivo) { cancelarGrupo(); return; }
    if (state.grupoSelId) { state.grupoSelId = null; desenharGrupos(); renderGrupos(); }
    fecharPops();
    fecharNotif();
    fecharPopup();
    if (state.selecaoLote) fecharWorkbench();
    if (state.aba === 'detalhe') {
      state.aba = 'equipes';
      state.docDetalhe = null;
      renderLista();
    }
  }

  // ============================ WORKBENCH (LOTES) ============================
  function instalarWorkbench(shadow) {
    const el = shadow.getElementById('sv-wb');
    const hdr = shadow.getElementById('sv-wb-hdr');
    if (!el || !hdr) return;
    let arrastando = false;
    let ox = 0;
    let oy = 0;
    const mover = (x, y) => {
      const maxX = Math.max(6, window.innerWidth - el.offsetWidth - 6);
      const maxY = Math.max(6, window.innerHeight - el.offsetHeight - 6);
      x = Math.max(6, Math.min(maxX, x));
      y = Math.max(6, Math.min(maxY, y));
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      state.wbJanela = Object.assign({}, state.wbJanela || {}, { x: x, y: y });
      ajustarLadoDrawer();
    };
    hdr.addEventListener('pointerdown', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      arrastando = true;
      const rect = el.getBoundingClientRect();
      ox = ev.clientX - rect.left;
      oy = ev.clientY - rect.top;
      try { hdr.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      ev.preventDefault();
    });
    hdr.addEventListener('pointermove', (ev) => {
      if (!arrastando) return;
      mover(ev.clientX - ox, ev.clientY - oy);
    });
    const soltar = () => {
      if (!arrastando) return;
      arrastando = false;
      salvarWbJanela();
    };
    hdr.addEventListener('pointerup', soltar);
    hdr.addEventListener('pointercancel', soltar);

    const grip = shadow.getElementById('sv-wb-resize');
    if (grip) {
      let redim = false, sx = 0, sy = 0, sw = 0, sh = 0;
      grip.addEventListener('pointerdown', (ev) => {
        redim = true;
        const r = el.getBoundingClientRect();
        sx = ev.clientX; sy = ev.clientY; sw = r.width; sh = r.height;
        try { grip.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        ev.preventDefault();
      });
      grip.addEventListener('pointermove', (ev) => {
        if (!redim) return;
        redimensionarWb(sw + ev.clientX - sx, sh + ev.clientY - sy);
      });
      const pararRedim = () => {
        if (!redim) return;
        redim = false;
        salvarWbJanela();
      };
      grip.addEventListener('pointerup', pararRedim);
      grip.addEventListener('pointercancel', pararRedim);
    }

    window.addEventListener('resize', () => {
      if (!el.hidden) {
        posicionarWorkbench();
        salvarWbJanela();
      }
    });
  }

  function redimensionarWb(w, h) {
    if (!state.ui || !state.ui.wb) return;
    const el = state.ui.wb;
    const maxW = Math.max(320, window.innerWidth - el.offsetLeft - 6);
    const maxH = Math.max(240, window.innerHeight - el.offsetTop - 6);
    w = Math.round(Math.max(320, Math.min(maxW, w)));
    h = Math.round(Math.max(240, Math.min(maxH, h)));
    el.style.width = w + 'px';
    el.style.maxHeight = 'none';
    el.style.height = h + 'px';
    state.wbJanela = Object.assign({}, state.wbJanela || {}, { w: w, h: h });
    ajustarLadoDrawer();
  }

  function salvarWbJanela() {
    salvarJSON('sv.wbJanela', state.wbJanela || {});
  }

  function ajustarLadoDrawer() {
    if (!state.ui || !state.ui.wb) return;
    const x = state.wbJanela && Number.isFinite(Number(state.wbJanela.x))
      ? Number(state.wbJanela.x)
      : state.ui.wb.getBoundingClientRect().left;
    const largura = state.ui.wbPoolWrap ? (state.ui.wbPoolWrap.offsetWidth || 310) : 310;
    state.ui.wb.classList.toggle('dir-right', x < largura + 10);
  }

  function posicionarWorkbench() {
    if (!state.ui || !state.ui.wb) return;
    const el = state.ui.wb;
    const r = state.wbJanela || {};
    if (r.w != null) {
      const w = Number(r.w) || 0;
      el.style.width = Math.round(Math.max(320, Math.min(Math.max(320, window.innerWidth - 6), w))) + 'px';
    }
    if (r.h != null) {
      const h = Number(r.h) || 0;
      el.style.height = Math.round(Math.max(240, Math.min(Math.max(240, window.innerHeight - 6), h))) + 'px';
      el.style.maxHeight = 'none';
    }
    let x = r.x == null ? NaN : Number(r.x);
    let y = r.y == null ? NaN : Number(r.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      x = Math.round((window.innerWidth - el.offsetWidth) / 2);
      y = Math.round((window.innerHeight - el.offsetHeight) / 2);
    }
    const maxX = Math.max(6, window.innerWidth - el.offsetWidth - 6);
    const maxY = Math.max(6, window.innerHeight - el.offsetHeight - 6);
    x = Math.max(6, Math.min(maxX, x));
    y = Math.max(6, Math.min(maxY, y));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    state.wbJanela = Object.assign({}, r, { x: x, y: y });
    ajustarLadoDrawer();
  }

  function abrirWorkbench(docs, loteId) {
    if (loteId) {
      const l = state.lotes.find((x) => x.id === loteId);
      if (!l) return;
      state.selecaoLote = {
        id: l.id, nome: l.nome, docs: l.docs.slice(), ordem: Object.assign({}, l.ordem || {}),
        origem: l.origem, equipe: l.equipe, auto: l.auto,
        ignorados: (l.ignorados || []).slice(), origemDia: Object.assign({}, l.origemDia || {})
      };
      state.editandoLote = l.id;
      state.loteAtivo = l.id;
    } else {
      state.selecaoLote = {
        id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        nome: 'Lote do dia',
        docs: Array.from(new Set((docs || []).map(String))),
        ordem: {}, origem: 'manual', equipe: 'sem', auto: false, ignorados: [], origemDia: {}
      };
      state.editandoLote = null;
    }
    // A gaveta "Sem equipe" abre sozinha quando o lote esta vazio e fica
    // recolhida quando ja ha servicos no lote.
    state.wbPoolAberto = !state.selecaoLote.docs.length;
    state.wbBuscaSeq += 1;
    state.wbBuscaTermo = '';
    state.wbBuscaItens = [];
    state.wbBuscaCarregando = false;
    if (state.ui && state.ui.wbBusca) state.ui.wbBusca.value = '';
    if (state.ui && state.ui.wbConfirm) state.ui.wbConfirm.hidden = true;
    if (state.ui) state.ui.wb.hidden = false;
    renderWorkbench();
    atualizarRotaLote();
    posicionarWorkbench();
    salvarWbJanela();
    if (state.source) state.source.changed();
  }

  function fecharWorkbench() {
    state.selecaoLote = null;
    state.editandoLote = null;
    state.wbBuscaSeq += 1;
    state.wbBuscaTermo = '';
    state.wbBuscaItens = [];
    state.wbBuscaCarregando = false;
    if (state.ui && state.ui.wbBusca) state.ui.wbBusca.value = '';
    limparPreviaLote();
    if (state.ui) {
      state.ui.wb.hidden = true;
      state.ui.wbMsg.textContent = '';
      if (state.ui.wbConfirm) state.ui.wbConfirm.hidden = true;
    }
    atualizarRotaLote();
    if (state.source) state.source.changed();
  }

  function alternarPoolWorkbench() {
    state.wbPoolAberto = !state.wbPoolAberto;
    renderWorkbench();
    ajustarLadoDrawer();
  }

  function itemWB(doc, i) {
    const s = state.porDoc.get(doc) || state.todosPorDoc.get(doc) || state.wbItens.get(doc);
    const sel = state.selecaoLote;
    const ancora = sel && sel.ordem && sel.ordem[doc];
    const st = s ? statusDe(s) : '';
    return '<div class="sv-wb-item">' +
      '<button type="button" class="sv-wb-seq' + (ancora ? ' anc' : '') + '" data-wb-seq="' + esc(doc) + '" ' +
      'title="' + (ancora ? 'Âncora definida: ' + ancora : 'Fixar este ponto como âncora da ordem') + '">' +
      (ancora ? ancora : (i + 1)) + '</button>' +
      '<div class="sv-wb-main">' +
      '  <div class="sv-wb-rua">' + (s ? esc(s.rua) + (s.bairro ? ', ' + esc(s.bairro) : '') : esc(doc)) + '</div>' +
      '  <div class="sv-wb-sub">' + (s ? esc(s.srv) + ' · doc ' + esc(s.doc) + ' · vence ' + fmtBR(s.venc) : '') + '</div>' +
      '</div>' +
      (s && s.obs ? '<span class="sv-wb-obs" title="' + esc(s.obs) + '">' + esc(s.obs) + '</span>' : '') +
      '<span class="sv-wb-tag ' + st + '">' + (s ? rotuloStatus(s) : '') + '</span>' +
      '<input class="sv-wb-ord" type="number" min="1" step="1" data-wb-ord="' + esc(doc) + '" ' +
      'value="' + (ancora || '') + '" placeholder="nº" title="Âncora numérica da ordem">' +
      '<button type="button" class="sv-wb-rm sv-mini danger" data-wb-rm="' + esc(doc) + '" title="Remover do lote">' + ICON.close + '</button>' +
      '</div>';
  }

  // ---- Previa do lote no mapa (numeracao 1..N durante a montagem) ----
  function limparPreviaLote() {
    const p = state.previaLote;
    state.previaLote = null;
    removerCamada('sv-previa', p);
  }

  function atualizarPreviaLote() {
    limparPreviaLote();
    const sel = state.selecaoLote;
    if (!sel || !state.map || !window.ol) return;
    const ol = window.ol;
    const pontos = sel.docs
      .map((d) => state.porDoc.get(d) || state.todosPorDoc.get(d) || state.wbItens.get(d))
      .filter((s) => s && Number.isFinite(s.lon) && Number.isFinite(s.lat));
    if (!pontos.length) return;
    try {
      const coords = pontos.map((s) => ol.proj.fromLonLat([s.lon, s.lat]));
      const fonte = new ol.source.Vector();
      if (coords.length > 1 && ol.geom && ol.geom.LineString) {
        fonte.addFeature(new ol.Feature({
          geometry: new ol.geom.LineString(coords),
          svPrevia: 'linha'
        }));
      }
      pontos.forEach((s, i) => {
        fonte.addFeature(new ol.Feature({
          geometry: new ol.geom.Point(coords[i]),
          svPrevia: 'parada',
          svNum: i + 1
        }));
      });
      const estilo = (feature) => {
        const n = feature.get('svPrevia') === 'parada' ? feature.get('svNum') : null;
        if (n) {
          return new ol.style.Style({
            image: new ol.style.Circle({
              radius: 11,
              fill: new ol.style.Fill({ color: '#0f4c5c' }),
              stroke: new ol.style.Stroke({ color: '#ffffff', width: 2.5 })
            }),
            text: new ol.style.Text({
              text: String(n),
              font: '600 11px sans-serif',
              fill: new ol.style.Fill({ color: '#ffffff' }),
              textAlign: 'center',
              textBaseline: 'middle'
            })
          });
        }
        return new ol.style.Style({
          stroke: new ol.style.Stroke({ color: '#e3a008', width: 3, lineDash: [8, 6] })
        });
      };
      const camada = new ol.layer.Vector({ name: 'sv-previa', source: fonte, zIndex: 1400, style: estilo });
      state.map.addLayer(camada);
      state.previaLote = { camada: camada, fonte: fonte };
    } catch (e) { /* mapa sem suporte a previa */ }
  }

  function limparBuscaWorkbench() {
    state.wbBuscaSeq += 1;
    state.wbBuscaTermo = '';
    state.wbBuscaItens = [];
    state.wbBuscaCarregando = false;
    if (state.ui && state.ui.wbBusca) state.ui.wbBusca.value = '';
    if (state.selecaoLote) renderWorkbench();
  }

  async function buscarWorkbench() {
    const ui = state.ui;
    if (!ui || !ui.wbBusca || !state.selecaoLote) return;
    const termo = ui.wbBusca.value.trim();
    if (!termo) return limparBuscaWorkbench();
    const seq = ++state.wbBuscaSeq;
    state.wbBuscaTermo = termo;
    state.wbBuscaItens = [];
    state.wbBuscaCarregando = true;
    renderWorkbench();
    let itens = buscarServicosLocal(termo);
    if (!itens.length) {
      try { itens = await buscarNoWfs(termo); } catch (e) { itens = []; }
    }
    // A gaveta é "Sem equipe": não oferece serviço que já tem equipe, que
    // sairia do lote sozinho na próxima sincronização.
    itens = itens.filter((s) => !s.equipe);
    if (seq !== state.wbBuscaSeq || !state.selecaoLote) return;
    state.wbBuscaCarregando = false;
    state.wbBuscaItens = itens;
    renderWorkbench();
  }

  function itemPoolWB(s) {
    return '<div class="sv-wb-item" data-wb-pool="' + esc(s.doc) + '" title="Clique para incluir no lote">' +
      '<span class="sv-wb-plus">' + ICON.plus + '</span>' +
      '<div class="sv-wb-main"><div class="sv-wb-rua">' + esc(s.rua) + (s.bairro ? ', ' + esc(s.bairro) : '') + '</div>' +
      '<div class="sv-wb-sub">' + esc(s.srv) + ' · doc ' + esc(s.doc) + ' · vence ' + fmtBR(s.venc) + '</div></div>' +
      (s.obs ? '<span class="sv-wb-obs" title="' + esc(s.obs) + '">' + esc(s.obs) + '</span>' : '') +
      '<span class="sv-wb-tag ' + statusDe(s) + '">' + rotuloStatus(s) + '</span>' +
      '</div>';
  }

  function renderWorkbench() {
    const ui = state.ui;
    if (!ui || !ui.wb) return;
    const sel = state.selecaoLote;
    if (!sel) { ui.wb.hidden = true; limparPreviaLote(); return; }
    ui.wb.hidden = false;
    ui.wbModo.textContent = state.editandoLote ? 'Editar lote' : 'Novo lote';
    ui.wbN.textContent = String(sel.docs.length);
    if (document.activeElement !== ui.wbNome) ui.wbNome.value = sel.nome || '';
    ui.wbSave.textContent = state.editandoLote ? 'Salvar lote' : 'Criar lote';
    ui.wbSel.innerHTML = sel.docs.length
      ? sel.docs.map((d, i) => itemWB(d, i)).join('')
      : '<div class="sv-empty"><b>Lote vazio</b><span>Use o Laço no mapa, a lista de sem equipe ou a busca.</span></div>';

    const noLote = new Set(sel.docs);
    const pool = state.servicos.filter((s) =>
      !s.equipe && !noLote.has(s.doc) && passaCidade(s) && (s.extra || srvPassa(s.srv)));
    ui.wbPoolN.textContent = String(pool.length);
    let itensPool = pool;
    let vazio = 'Nenhum serviço sem equipe no critério atual.';
    if (state.wbBuscaTermo) {
      itensPool = state.wbBuscaItens.filter((s) => !noLote.has(s.doc));
      ui.wbPoolTtl.innerHTML = 'Resultados da busca <span class="sv-hint">clique para incluir</span>';
      vazio = state.wbBuscaItens.length ? 'Todos os resultados já estão no lote.' : 'Nenhum serviço encontrado.';
    } else {
      ui.wbPoolTtl.innerHTML = 'Serviços sem equipe <span class="sv-hint">clique para incluir</span>';
    }
    ui.wbPool.innerHTML = state.wbBuscaCarregando
      ? '<div class="sv-empty"><span>Buscando...</span></div>'
      : (itensPool.length ? itensPool.map(itemPoolWB).join('')
        : '<div class="sv-empty"><span>' + vazio + '</span></div>');
    ui.wbPoolWrap.hidden = !state.wbPoolAberto;
    ui.wbPoolBtn.classList.toggle('on', state.wbPoolAberto);
    ui.wbPoolCaret.style.transform = state.wbPoolAberto ? 'rotate(90deg)' : 'none';
    atualizarPreviaLote();
  }

  function adicionarAoLote(doc) {
    const sel = state.selecaoLote;
    if (!sel || !doc) return;
    const item = state.porDoc.get(doc) || state.todosPorDoc.get(doc) ||
      state.wbBuscaItens.find((x) => x.doc === doc);
    if (item) state.wbItens.set(doc, item);
    if (sel.docs.indexOf(doc) === -1) sel.docs.push(doc);
    renderWorkbench();
    if (state.source) state.source.changed();
  }

  function removerDoLote(doc) {
    const sel = state.selecaoLote;
    if (!sel) return;
    const i = sel.docs.indexOf(doc);
    if (i !== -1) sel.docs.splice(i, 1);
    if (sel.ordem) delete sel.ordem[doc];
    renderWorkbench();
    if (state.source) state.source.changed();
  }

  function aplicarAncoraDaBolinha(el) {
    const sel = state.selecaoLote;
    if (!sel || !el) return;
    const doc = el.getAttribute('data-wb-seq');
    const i = sel.docs.indexOf(doc);
    if (i === -1) return;
    if (!sel.ordem) sel.ordem = {};
    if (sel.ordem[doc] === i + 1) delete sel.ordem[doc];
    else sel.ordem[doc] = i + 1;
    renderWorkbench();
    flashStatus(sel.ordem[doc] ? ('Âncora ' + sel.ordem[doc] + ' fixada') : 'Âncora removida');
  }

  // Muda um servico de posicao na hora (numero digitado no campo "nº"), sem
  // precisar salvar e reabrir o lote. As ancoras dos servicos deslocados
  // acompanham o movimento, para nao apontarem para posicoes antigas.
  function moverServicoNoLote(doc, destino) {
    const sel = state.selecaoLote;
    if (!sel) return;
    const from = sel.docs.indexOf(doc);
    if (from === -1) return;
    if (!sel.ordem) sel.ordem = {};
    const n = sel.docs.length;
    const to = Math.max(0, Math.min(n - 1, destino - 1));
    if (from !== to) {
      const item = sel.docs.splice(from, 1)[0];
      sel.docs.splice(to, 0, item);
      Object.keys(sel.ordem).forEach((d) => {
        if (d === doc) return;
        const a = Number(sel.ordem[d]);
        if (!Number.isInteger(a) || a <= 0) return;
        const ia = a - 1;
        if (from < to && ia > from && ia <= to) sel.ordem[d] = ia;
        else if (from > to && ia >= to && ia < from) sel.ordem[d] = ia + 2;
      });
    }
    sel.ordem[doc] = to + 1;
    renderWorkbench();
    if (state.source) state.source.changed();
    if (state.ui && state.ui.wbMsg) {
      state.ui.wbMsg.classList.remove('erro');
      state.ui.wbMsg.textContent = 'Serviço movido para a posição ' + (to + 1) + '.';
    }
  }

  // Limpa as ancoras/numeracao da rota do lote em edicao. Os servicos
  // permanecem no lote; a previa do mapa volta a seguir a ordem da lista.
  function limparRotaWorkbench() {
    const sel = state.selecaoLote;
    if (!sel) return;
    sel.ordem = {};
    if (state.ui) {
      if (state.ui.wbConfirm) state.ui.wbConfirm.hidden = true;
      state.ui.wbMsg.classList.remove('erro');
      state.ui.wbMsg.textContent = 'Âncoras e numeração limpas. A sequência volta a ser a da lista.';
    }
    renderWorkbench();
    if (state.source) state.source.changed();
    flashStatus('Âncoras do lote limpas');
  }

  function otimizarWorkbench() {
    const sel = state.selecaoLote;
    if (!sel || sel.docs.length < 2) {
      flashStatus('Selecione ao menos dois serviços para otimizar.');
      return;
    }
    if (state.ui) {
      state.ui.wbMsg.textContent = 'Otimizando rota...';
      state.ui.wbMsg.classList.remove('erro');
    }
    setTimeout(() => {
      sel.docs = otimizarComAncoras(sel.docs, sel.ordem || {});
      renderWorkbench();
      if (state.ui) state.ui.wbMsg.textContent = 'Sequência 1..' + sel.docs.length + ' numerada no mapa.';
      if (state.source) state.source.changed();
    }, 30);
  }

  function salvarWorkbench() {
    const sel = state.selecaoLote;
    if (!sel) return;
    if (!sel.docs.length) {
      if (state.ui) {
        state.ui.wbMsg.textContent = 'Inclua ao menos um serviço antes de salvar.';
        state.ui.wbMsg.classList.add('erro');
      }
      return;
    }
    const dados = {
      id: sel.id,
      nome: (sel.nome || 'Lote').slice(0, 40),
      docs: sel.docs.slice(),
      ordem: sel.ordem || {},
      origem: sel.origem || 'manual',
      equipe: sel.equipe || 'sem',
      auto: !!sel.auto,
      ignorados: sel.ignorados || [],
      origemDia: sel.origemDia || {}
    };
    if (state.editandoLote) {
      const i = state.lotes.findIndex((l) => l.id === state.editandoLote);
      if (i >= 0) state.lotes[i] = dados;
      else state.lotes.push(dados);
    } else {
      state.lotes.push(dados);
    }
    salvarLotes();
    const nome = dados.nome;
    const qtd = dados.docs.length;
    const editando = !!state.editandoLote;
    state.editandoLote = null;
    fecharWorkbench();
    sincronizarLotes();
    renderTally();
    renderLista();
    toast('Lote "' + nome + '" ' + (editando ? 'atualizado' : 'criado') + ' com ' + qtd + ' serviço(s).',
      { tipo: 'sistema', cat: 'lotes' });
  }

  // ============================ ATUALIZACAO ============================
  async function atualizarTudo(silencioso, primeira) {
    if (state.atualizando) {
      // Guarda o pedido mais recente (ex.: troca de regional) para rodar assim
      // que a atualizacao em curso terminar.
      state.refreshPendente = { silencioso: silencioso, primeira: primeira };
      return;
    }
    state.atualizando = true;
    progresso(4);
    try {
      await carregar();
      montarServicos();
      preencherFiltros();
      atualizarCabecalhoRegiao();
      atualizarBadgeCidades();
      renderTally();
      renderLista();
      desenharMapa();
      desenharZona();
      desenharGrupos();
      renderGrupos();
      sincronizarRegra();
      progresso(100);
      if (!silencioso) {
        if (state.avisoParcial) {
          toast(state.avisoParcial, { tipo: 'sistema', ms: 7000 });
          flashStatus(state.avisoParcial);
        } else {
          flashStatus('Atualizado às ' + (state.atualizadoEm || ''));
        }
      } else if (state.avisoParcial) {
        atualizarStatus('atualização parcial às ' + (state.atualizadoEm || ''));
      }
      // Carga parcial (no boot do Geomapas despachos/veiculos costumam estourar):
      // tenta de novo em 15 s para os serviços não ficarem "sem equipe" até o
      // próximo ciclo de 5 min. Uma retentativa por carga boa.
      if (state.avisoParcial && !state.retryParcial) {
        state.retryParcial = true;
        setTimeout(() => atualizarTudo(true), 15000);
      } else if (!state.avisoParcial) {
        state.retryParcial = false;
      }
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (silencioso && !primeira) {
        // Refresh automatico: avisa discreto, sem poluir o sino de notificacoes.
        atualizarStatus('falha ao atualizar (' + msg + ') · nova tentativa em ' + CONFIG.refreshMin + ' min');
      } else {
        toast('Falha ao atualizar: ' + msg, { tipo: 'erro', ms: 8000 });
        atualizarStatus('erro ao atualizar');
      }
    } finally {
      state.atualizando = false;
      setTimeout(() => { if (!state.atualizando) progresso(null); }, 500);
      if (state.refreshPendente) {
        const p = state.refreshPendente;
        state.refreshPendente = null;
        atualizarTudo(p.silencioso, p.primeira);
      }
    }
  }

  // ============================ ATALHOS INTERNOS ============================
  // Config oculta: alterna a numeracao da rota real entre "real" (rank do
  // despacho, com buracos) e "visivel" (1..N na ordem exibida).
  window.__svRotaNum = function (modo) {
    if (modo !== 'real' && modo !== 'visivel') return state.rotaNum;
    state.rotaNum = modo;
    salvarRotaNum();
    renderLista();
    desenharMapa();
    return state.rotaNum;
  };

  // ============================ INICIO ============================
  function iniciar() {
    carregarPreferencias();

    criarCamada();
    criarUI();
    aplicarModo();
    try {
      if (!localStorage.getItem('sv.tutorialVisto')) {
        setTimeout(() => { try { toast('Novo aqui? Clique no botão "?" ao lado do painel para o tutorial.', { cat: 'sistema' }); } catch (e) { /* ignore */ } }, 1500);
        localStorage.setItem('sv.tutorialVisto', '1');
      }
    } catch (e) { /* ignore */ }

    document.addEventListener('keydown', escutarEscLaco, true);

    // Primeira carga so depois da pagina terminar de carregar: no boot do
    // Geomapas as nossas consultas disputam o servidor com as do proprio app e
    // acabam estourando o tempo/retornando erro de rede.
    const primeiraCarga = () => setTimeout(() => atualizarTudo(false, true), 1000);
    if (document.readyState === 'complete') primeiraCarga();
    else window.addEventListener('load', primeiraCarga, { once: true });
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(() => atualizarTudo(true), CONFIG.refreshMin * 60000);

    const atualizarStamp = () => {
      if (state.ui && state.ui.stamp) {
        state.ui.stamp.innerHTML = '<b>' + (state.atualizadoEm || '--:--') + '</b>' +
          '<span class="sv-stamp-lbl">última atualização</span>';
      }
    };
    setInterval(atualizarStamp, 20000);
    atualizarStamp();

    // Pisca os marcadores das religações despachadas. A cadência acelera conforme
    // o prazo se aproxima (500ms a 3h → 50ms a 40min). A lista usa a mesma
    // cadência por item, via CSS var --sv-rlnr-ms.
    if (state.alertaTimer) clearTimeout(state.alertaTimer);
    agendarPiscaMapa();
    if (state.alertaListaTimer) clearInterval(state.alertaListaTimer);
    state.alertaListaTimer = setInterval(atualizarPiscaLista, 1000);
  }

  function agendarPiscaMapa() {
    // Pisca desligado: o anel fica estático; nada a alternar.
    if (!state.alertaRlnr.on) {
      state.alertaMapaOn = true;
      return;
    }
    // A cadência só precisa ser recalculada de vez em quando (varia por minuto).
    // Antes refazia a varredura de todos os serviços a cada tique (10x/s).
    const agora = Date.now();
    if (!state.alertaMsQuando || agora - state.alertaMsQuando > 1000) {
      state.alertaMsQuando = agora;
      const alertas = (state.servicos || []).filter(alertaRlnr);
      state.alertaMs = alertas.length
        ? Math.max(state.alertaRlnr.rapido, Math.min.apply(null, alertas.map(intervaloAlertaRlnr)))
        : 0;
    }
    if (!state.alertaMs) {
      // Sem alerta agora: reavalia periodicamente para começar a piscar quando
      // o prazo entrar na janela de 3h.
      state.alertaMapaOn = true;
      state.alertaTimer = setTimeout(agendarPiscaMapa, 5000);
      return;
    }
    state.alertaMapaOn = !state.alertaMapaOn;
    try { if (state.source && state.source.changed) state.source.changed(); } catch (e) { /* ignore */ }
    state.alertaTimer = setTimeout(agendarPiscaMapa, state.alertaMs);
  }

  function atualizarPiscaLista() {
    if (!state.alertaRlnr.on) return;
    if (!state.ui || !state.ui.list) return;
    const itens = state.ui.list.querySelectorAll('.sv-alerta-rlnr');
    if (!itens.length) return;
    itens.forEach((el) => {
      const doc = el.getAttribute('data-doc-item');
      const s = doc ? state.porDoc.get(doc) : null;
      if (!s) return;
      const ms = intervaloAlertaRlnr(s);
      if (ms && Number(el.style.getPropertyValue('--sv-rlnr-ms').replace('ms', '')) !== ms) {
        el.style.setProperty('--sv-rlnr-ms', ms + 'ms');
      }
    });
  }

  // Aplicado ao ligar/desligar o pisca ou mexer na cadência: re-renderiza a
  // lista (classe estática x animada) e o mapa (anel aceso/fraco), e reinicia
  // o agendador do mapa.
  function aplicarAlertaRlnr() {
    if (state.alertaTimer) clearTimeout(state.alertaTimer);
    state.alertaTimer = null;
    state.alertaMs = 0;
    state.alertaMsQuando = 0;
    if (state.ui && state.ui.list) renderLista();
    desenharMapa();
    agendarPiscaMapa();
  }

  // Espelha state.alertaRlnr nos controles do popup de notificações.
  function renderAlertaControles() {
    if (!state.ui || !state.ui.notifPop) return;
    const a = state.alertaRlnr;
    const piso = CONFIG.alertaRlnrMsPiso;
    const teto = CONFIG.alertaRlnrMsTeto;
    const pct = (ms) => ((ms - piso) / (teto - piso)) * 100;
    const pop = state.ui.notifPop;
    const min = pop.querySelector('#sv-alerta-min');
    const max = pop.querySelector('#sv-alerta-max');
    const fill = pop.querySelector('#sv-alerta-fill');
    if (min) min.value = String(a.rapido);
    if (max) max.value = String(a.lento);
    if (fill) {
      fill.style.left = pct(a.rapido) + '%';
      fill.style.width = (pct(a.lento) - pct(a.rapido)) + '%';
    }
    const bR = pop.querySelector('#sv-alerta-rapido');
    const bL = pop.querySelector('#sv-alerta-lento');
    if (bR) bR.textContent = a.rapido + ' ms';
    if (bL) bL.textContent = a.lento + ' ms';
  }

  // O Geomapas pode atribuir window.ol e criar o ol.Map no mesmo tick. O polling
  // de 100 ms perdia essa janela no primeiro acesso e o painel so subia depois
  // do Ctrl+R. Travar a atribuição coloca o patch antes de qualquer mapa.
  (function vigiarOl() {
    let valor = window.ol;
    const armar = (o) => {
      if (!o) return;
      try {
        if (o.__svVigiado) return;
        Object.defineProperty(o, '__svVigiado', { value: true, configurable: true });
      } catch (e) { return; }
      let MapCtor = o.Map;
      try {
        Object.defineProperty(o, 'Map', {
          configurable: true, enumerable: true,
          get() { return MapCtor; },
          set(v) { MapCtor = v; patchOl(); }
        });
      } catch (e) { /* namespace selado: o polling cobre */ }
      patchOl();
    };
    try {
      Object.defineProperty(window, 'ol', {
        configurable: true, enumerable: true,
        get() { return valor; },
        set(v) { valor = v; try { armar(v); } catch (e) { /* nunca quebrar o app */ } }
      });
    } catch (e) { /* ignore */ }
    armar(valor);
  })();

  (function aguardarOl() {
    let n = 0;
    const t = setInterval(() => {
      n++;
      if (patchOl()) {
        clearInterval(t);
        // Se o mapa já existia antes do patch (Tampermonkey injetado tarde),
        // procura a instância viva para não depender de uma nova criação.
        if (!state.map) {
          let m = 0;
          const tf = setInterval(() => {
            m++;
            if (state.map) return clearInterval(tf);
            const achado = acharMapaGlobal();
            if (achado) { clearInterval(tf); registrarMapa(achado); return; }
            if (m > 240) clearInterval(tf);
          }, 500);
        }
        return;
      }
      if (n > 1200) clearInterval(t);
    }, 100);
  })();

})();