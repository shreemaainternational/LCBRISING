"""Read-only, single-club report generation. No portal submission or CRM writes."""
from __future__ import annotations
import argparse, hashlib, io, json, os, re, subprocess, tempfile, uuid
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler
from zoneinfo import ZoneInfo
from PIL import Image
from docx import Document
from layout import *

MAX_ROWS = 10000
PENDING = 'Not verified'
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def get(url, headers=None, max_bytes=15_000_000):
    if urlsplit(url).scheme != 'https':
        raise ValueError('HTTPS required')
    with build_opener(NoRedirect()).open(Request(url, headers=headers or {}), timeout=30) as r:
        b = r.read(max_bytes+1)
    if len(b)>max_bytes:
        raise ValueError('Response too large')
    return b

class CRM:
    def __init__(self):
        self.base=os.environ['SUPABASE_URL'].rstrip('/')
        u=urlsplit(self.base)
        if u.scheme!='https' or not u.hostname or not u.hostname.endswith('.supabase.co') or u.path or u.username or u.password or u.query or u.fragment or u.port:
            raise ValueError('Expected hosted Supabase project URL')
        key=os.environ['SUPABASE_SERVICE_ROLE_KEY']
        self.headers={'apikey':key,'Authorization':'Bearer '+key}
        self.club=str(uuid.UUID(os.environ['REPORT_CLUB_ID']))
    def rows(self, table, filters, cols='*'):
        out=[]
        for offset in range(0,MAX_ROWS,200):
            q={'select':cols,'limit':200,'offset':offset,'order':'id.asc',**filters}
            chunk=json.loads(get(self.base+'/rest/v1/'+table+'?'+urlencode(q),self.headers))
            if not isinstance(chunk,list): raise ValueError('Unexpected CRM response')
            out.extend(chunk)
            if len(chunk)<200: return out
        raise ValueError('CRM row limit reached: refusing incomplete report')
    def snapshot(self, start, end):
        scope={'club_id':'eq.'+self.club}
        clubs=self.rows('clubs',{'id':'eq.'+self.club},'id,name')
        if len(clubs)!=1: raise ValueError('Club scope not found')
        portal=self.rows('service_activities',scope,'id,club_id,activity_id,service_activity_id,title,description,start_date,end_date,status,report_complete,cause,project_type,people_served,total_volunteers,total_volunteer_hours,donation_to_lcif,total_funds_donated_usd_capped,total_funds_raised_usd_capped,imported_at')
        crm=self.rows('activities',{**scope,'date':'gte.'+start,'and':'(date.lte.'+end+')'},'id,club_id,title,date,description,category,beneficiaries,service_hours,expenses,location,photos,before_photos,after_photos,lions_report_id,lions_status,approval_status')
        members=self.rows('members',{**scope,'deleted_at':'is.null'},'id,status')
        return {'club_id':self.club,'club':clubs[0],'portal':portal,'crm':crm,'members':members,
                'source':'CRM service_activities (imported Portal records); activities; members',
                'read_at':datetime.now(ZoneInfo('Asia/Kolkata')).isoformat()}
    def photo(self,url):
        u=urlsplit(url); base=urlsplit(self.base)
        if u.scheme!='https' or u.netloc!=base.netloc or not u.path.startswith('/storage/v1/object/public/') or u.query or u.fragment:
            return None
        # Existing club-scoped CRM URLs only. Never send a service-role key to a photo URL.
        try:
            raw=get(url,max_bytes=8_000_000)
            return image_bytes(raw)
        except Exception:
            return None

def image_bytes(raw):
    with Image.open(io.BytesIO(raw)) as im:
        if im.format not in ('JPEG','PNG','WEBP') or im.width*im.height>20_000_000: return None
        im.thumbnail((1000,750))
        token=io.BytesIO(); im.convert('RGB').save(token,'JPEG',quality=85);token.seek(0);return token

def v(x): return PENDING if x is None or x=='' else str(x)
def short(x,n=600): 
    s=v(x)
    return s if len(s)<=n else s[:n-25]+'… (see full snapshot)'
def reported(x): return str(x.get('status') or '').strip().lower()=='reported' and x.get('report_complete') is True

def normalize(s,start,end):
    club=s['club_id']; acts={}; notes=[]; seen=set(); used=set()
    for a in s['crm']:
        if a.get('club_id')!=club: raise ValueError('Cross-club CRM record')
        if a['id'] in acts: raise ValueError('Repeated CRM identity')
        acts[a['id']]=a
    records=[]
    for p in s['portal']:
        if p.get('club_id')!=club: raise ValueError('Cross-club portal record')
        d=p.get('end_date') or p.get('start_date')
        if d and not start<=d<=end: continue
        if not d and str(p.get('status')).lower()!='draft':
            notes.append('Undated non-draft record excluded from year: '+v(p.get('service_activity_id')));continue
        key=p.get('service_activity_id')
        if not key: notes.append('Portal record without ID omitted: '+v(p.get('id')));continue
        if key in seen: raise ValueError('Duplicate portal ID')
        seen.add(key)
        a=acts.get(p.get('activity_id'))
        if a and a.get('lions_report_id') not in (None,'',key):
            notes.append(key+': conflicting CRM ID; no photo association');a=None
        if a and a['id'] in used:
            notes.append(key+': CRM row already linked; no photo association');a=None
        if a: used.add(a['id'])
        if a and a.get('lions_status')=='submitted' and not reported(p):
            notes.append(key+': CRM submitted but portal not confirmed')
        r={**p,'date':d,'key':key,'confirmed':reported(p),'crm':a or {}}
        if not d: notes.append(key+': undated draft, year unverified; no totals')
        records.append(r)
    for a in acts.values():
        if a['id'] in used: continue
        if a.get('lions_report_id') in seen:
            notes.append('Unlinked CRM record shares portal ID; excluded: '+a['id']);continue
        records.append({'key':'CRM-'+a['id'],'date':a.get('date'),'title':a.get('title'),
                        'description':a.get('description'),'cause':a.get('category'),'status':'CRM only; portal unverified',
                        'confirmed':False,'crm':a})
    records.sort(key=lambda r:(r.get('date') or '9999',r['key']))
    return records,notes

def metric(r,k):
    value=r.get(k)
    # Existing importer stores blank numeric cells as zero. No evidence makes zero ambiguous.
    if value in (None,0,'0','0.00'): return None
    return value

def subtotal(records,k):
    known=[metric(r,k) for r in records if r['confirmed']]
    return str(sum(float(x) for x in known if x is not None)).removesuffix('.0') if any(x is not None for x in known) else PENDING

def setup(brand):
    d=Document(); s=d.sections[0]; s.page_width=Mm(210);s.page_height=Mm(297)
    s.top_margin=Mm(38);s.bottom_margin=Mm(14);s.left_margin=s.right_margin=Mm(14);s.header_distance=Mm(8)
    style=d.styles['Normal'];style.font.name='Calibri';style.font.size=Pt(9)
    h=table(s.header,[30,122,30],border=False)
    for i,key in [(0,'international_logo'),(2,'district_logo')]:
        logo=brand.get(key)
        if not logo: raise ValueError('Both branding logos required')
        h.cell(0,i).paragraphs[0].add_run().add_picture(str(logo),height=Mm(23))
    write(h.cell(0,1),'LIONS INTERNATIONAL',18,True,BLUE,WD_ALIGN_PARAGRAPH.CENTER)
    p=h.cell(0,1).add_paragraph(brand['club_name']);pformat(p,12,True,BLUE,WD_ALIGN_PARAGRAPH.CENTER)
    p=h.cell(0,1).add_paragraph(brand['hierarchy']);pformat(p,9,False,INK,WD_ALIGN_PARAGRAPH.CENTER)
    p=s.footer.paragraphs[0];p.text='WE SERVE  •  SERVICE FIRST  •  PAGE ';pformat(p,8,True,BLUE,WD_ALIGN_PARAGRAPH.CENTER);xml(p._p,'w:fldSimple',**{'w:instr':'PAGE'})
    return d

def heading(d,title,sub):
    para(d,title.upper(),17,True,BLUE,WD_ALIGN_PARAGRAPH.CENTER);para(d,sub,9,True,BLUE,WD_ALIGN_PARAGRAPH.CENTER);gap(d)
def pairs(d,items):
    t=table(d,[53,129],len(items))
    for row,(k,val) in zip(t.rows,items):
        shade(row.cells[0],LIGHT);write(row.cells[0],k,9,True);write(row.cells[1],short(val,130),9);height(row,6)
    gap(d)
def block(d,title,txt,mm=16):
    section(d,title);t=table(d,[182]);write(t.cell(0,0),short(txt),9);height(t.rows[0],mm);gap(d)
def photos(d,urls,loader):
    section(d,'Photographs / supporting evidence');t=table(d,[91,91],2);height(t.rows[0],37)
    count=0
    for idx,u in enumerate(dict.fromkeys(urls)):
        if idx>=20 or count==2:break
        image=loader(u)
        if image:
            p=t.cell(0,count).paragraphs[0];p.alignment=WD_ALIGN_PARAGRAPH.CENTER
            p.add_run().add_picture(image,height=Mm(29));count+=1
    for j in range(2): write(t.cell(1,j),'CRM linked photograph' if j<count else 'Blank frame / pending',8)
    gap(d);return count
def signoff(d,brand,read_at):
    pairs(d,[('Prepared on',read_at[:10]),('CRM read at (IST)',read_at),('Evidence / voucher ref.',' ')])
    t=table(d,[60,61,61],border=False)
    for c,k,role in zip(t.rows[0].cells,['chair','secretary','president'],['Project Chairperson','Club Secretary','Club President']):
        write(c,'___________________',8,False,BLUE,WD_ALIGN_PARAGRAPH.CENTER)
        p=c.add_paragraph(brand.get(k,PENDING));pformat(p,9,True,BLUE,WD_ALIGN_PARAGRAPH.CENTER)
        p=c.add_paragraph(role);pformat(p,8,False,INK,WD_ALIGN_PARAGRAPH.CENTER)

OTHER=['Monthly Club Performance Report','Membership Growth Report','Financial & Expenditure Report','Leadership & Training Report','LCIF Contribution & MJF Report','Zone Advisory Meeting Report','Region Performance Report','District Governor Visit Report','Cabinet Portfolio Report','Annual Club Action Plan','Annual Social Impact Report','International & District Dues Report','Meeting Agenda & Minutes','Project Proposal & Completion Report']
def render(s,brand,start,end,out,loader):
    rs,notes=normalize(s,start,end)
    if len(rs)>30: notes.append('More than 30 records: first volume holds 30; remaining included in supplementary volume.')
    confirmed=[r for r in rs if r['confirmed']]
    totals=[('Reported records',len(confirmed)),('People served (known subtotal)',subtotal(rs,'people_served')),('Volunteers (known subtotal)',subtotal(rs,'total_volunteers')),('Volunteer hours (known subtotal)',subtotal(rs,'total_volunteer_hours'))]
    members=sum(m.get('status')=='active' for m in s['members'])
    d=setup(brand); photo_count=0
    for i in range(30):
        if i:d.add_page_break()
        heading(d,'Service Activity Report',f'LCI-01  |  Form {i+1:02d} of 30  |  {start} to {end}')
        r=rs[i] if i<len(rs) else {}; a=r.get('crm',{})
        pairs(d,[('Activity ID',r.get('key')),('Title',r.get('title') or 'Reserved'),('Activity date',r.get('date')),('Cause / project type',v(r.get('cause'))+' / '+v(r.get('project_type'))),('Venue',a.get('location')),('Portal activity status',r.get('status') or 'Not assigned'),('Portal imported at',r.get('imported_at')),('People / volunteers / hours',' / '.join(v(metric(r,k)) for k in ('people_served','total_volunteers','total_volunteer_hours'))),('Expenses (CRM; INR)',a.get('expenses'))])
        block(d,'Activity description',r.get('description') or a.get('description'),22)
        block(d,'Outcome / impact','Confirmed as reported; metric values above are imported source fields, not unique reach.' if r.get('confirmed') else 'Not independently confirmed; officer review required.',15)
        urls=[u for k in ('photos','before_photos','after_photos') for u in (a.get(k) or []) if isinstance(u,str)]
        photo_count+=photos(d,urls,loader)
        signoff(d,brand,s['read_at'])
    specific={
      0:totals+[('Active members (CRM)',members)],
      1:[('Current active CRM members',members),('Opening/additions/drops',PENDING)],
      2:[('CRM expenses','See individual records; reconcile with ledger'),('Portal funds donated USD capped',subtotal(rs,'total_funds_donated_usd_capped')),('Portal funds raised USD capped',subtotal(rs,'total_funds_raised_usd_capped'))],
      4:[('LCIF-marked reported records',sum(r.get('donation_to_lcif') is True for r in confirmed)),('MJF / PMJF',PENDING)],
      5:totals+[('Scope','This club only; no zone totals')],
      6:totals+[('Scope','This club only; no region totals')],
      10:totals,
      12:[('Meeting records',sum(str(r.get('cause')).lower()=='administration' for r in rs)),('Signed minutes',PENDING)],
      13:[('Reported projects',len(confirmed)),('Targets and budget',PENDING)]
    }
    for i,title in enumerate(OTHER):
        d.add_page_break();heading(d,title,f'LCI-{i+2:02d}  |  {start} to {end}')
        pairs(d,specific.get(i,[('Verified source detail',PENDING)]))
        block(d,'Review / reconciliation','Club-level source snapshot only. No invented attendance, finance, dates or official approvals. Any missing governance, dues or training records require authorized evidence.',30)
        block(d,'Next action','Responsible officer to verify pending fields and approve this record.',24)
        photos(d,[],loader);signoff(d,brand,s['read_at'])
    d.save(out/'44-form-pack.docx')
    master=setup(brand);heading(master,'Master Service & Governance Report',f'{start} to {end}  |  DRAFT FOR REVIEW')
    pairs(master,totals+[('Active members (CRM)',members),('Records in register',len(rs)),('Images inserted',photo_count),('Source',s['source'])])
    block(master,'Reconciliation','Only explicit Reported + complete records counted. Imported zeros are ambiguous (legacy CSV importer); subtotals are known nonzero values, not authoritative portal aggregate totals.',25)
    block(master,'Review findings','; '.join(notes) or 'No identity conflicts detected. Portal freshness and missing fields remain subject to review.',30)
    master.add_page_break();heading(master,'Activity register','All sourced activities; unconfirmed records excluded from totals')
    for r in rs:
        para(master,short(r['key']+' | '+v(r['date'])+' | '+v(r.get('title'))+' | '+v(r.get('status')),160),8)
    master.save(out/'master-report.docx')
    if len(rs)>30:
        extra=setup(brand)
        for r in rs[30:]:
            if len(extra.paragraphs)>0:extra.add_page_break()
            heading(extra,'Supplementary Activity',r['key'])
            pairs(extra,[('Title',r.get('title')),('Date',r.get('date')),('Portal status',r.get('status'))])
            block(extra,'Description',r.get('description'));signoff(extra,brand,s['read_at'])
        extra.save(out/'supplementary-activities.docx')
    return {'records':len(rs),'reported':len(confirmed),'photos':photo_count,'notes':notes,'totals':dict(totals)}

def main():
    p=argparse.ArgumentParser();p.add_argument('--brand',required=True);p.add_argument('--start',required=True);p.add_argument('--end',required=True);p.add_argument('--output',required=True);p.add_argument('--snapshot');p.add_argument('--docx-only',action='store_true');args=p.parse_args()
    start=date.fromisoformat(args.start).isoformat();end=date.fromisoformat(args.end).isoformat()
    if start>end:raise ValueError('Invalid date range')
    os.umask(0o077)
    brand=json.loads(Path(args.brand).read_text())
    crm=None if args.snapshot else CRM()
    snap=json.loads(Path(args.snapshot).read_text()) if args.snapshot else crm.snapshot(start,end)
    # Production uses a server-owned config and exact UUID; never accepts an untrusted browser-supplied club id.
    if snap['club_id']!=brand['club_id']: raise ValueError('Brand and snapshot club mismatch')
    dest=Path(args.output);dest.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        out=Path(tmp);result=render(snap,brand,start,end,out,crm.photo if crm else lambda _:None)
        (out/'source-snapshot.json').write_text(json.dumps(snap,ensure_ascii=False,indent=2))
        if not args.docx_only:
            subprocess.run(['soffice','-env:UserInstallation=file://'+str(out/'lo-profile'),'--headless','--convert-to','pdf','--outdir',str(out),*[str(f) for f in out.glob('*.docx')]],check=True,timeout=180,capture_output=True)
            import fitz
            for f in out.glob('*.docx'):
                pdf=f.with_suffix('.pdf')
                if not pdf.exists(): raise ValueError('PDF conversion missing')
                with fitz.open(pdf) as doc:
                    if f.name=='44-form-pack.docx' and len(doc)!=44: raise ValueError('Pack must have exactly 44 pages')
        files={f.name:hashlib.sha256(f.read_bytes()).hexdigest() for f in out.iterdir() if f.is_file()}
        result.update({'source_read_at':snap['read_at'],'files':files,'mode':'offline fixture' if args.snapshot else 'CRM read-only','status':'draft'})
        (out/'manifest.json').write_text(json.dumps(result,indent=2))
        version=datetime.now(ZoneInfo('Asia/Kolkata')).strftime('%Y%m%dT%H%M%S')+'-'+uuid.uuid4().hex[:8]
        final=dest/version;final.mkdir(mode=0o700)
        for f in out.iterdir():
            if f.is_file():f.rename(final/f.name)
        pointer=dest/('.latest-'+uuid.uuid4().hex);pointer.write_text(version);pointer.replace(dest/'LATEST')
        print(json.dumps({'status':'draft','version':version,'records':result['records'],'reported':result['reported'],'photos':result['photos']}))
if __name__=='__main__':main()
