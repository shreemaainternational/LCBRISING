from docx import Document
from docx.shared import Mm, Pt, RGBColor
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT, WD_ROW_HEIGHT_RULE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.enum.style import WD_STYLE_TYPE
from pathlib import Path
import re
BLUE='073675'; GOLD='D6A626'; INK='203653'; LIGHT='EAF1FA'; LINE='AEBFD3'; PALE='F5F8FC'
def xml(p, name, **attrs):
    e=OxmlElement(name)
    for k,v in attrs.items(): e.set(qn(k),str(v))
    p.append(e);return e
def shade(c,color):
    xml(c._tc.get_or_add_tcPr(),'w:shd',**{'w:fill':color})
def pformat(p, size=10,bold=False,color=INK,align=None):
    p.paragraph_format.space_before=Pt(0)
    p.paragraph_format.space_after=Pt(0)
    p.paragraph_format.line_spacing=1.0
    if align is not None:p.alignment=align
    for r in p.runs:
        r.font.name='Calibri';r.font.size=Pt(size);r.font.bold=bold;r.font.color.rgb=RGBColor.from_string(color)
    return p
def write(c,s='',size=10,bold=False,color=INK,align=None):
    p=c.paragraphs[0];p.text=s;pformat(p,size,bold,color,align);return p
def borders(t,color=LINE,sz=5):
    pr=t._tbl.tblPr; b=xml(pr,'w:tblBorders')
    for e in ['top','left','bottom','right','insideH','insideV']:
        xml(b,'w:'+e,**{'w:val':'single' if sz else 'nil','w:sz':sz,'w:color':color})
def table(parent,widths,rows=1,border=True):
    t=parent.add_table(rows=rows,cols=len(widths)) if isinstance(parent,Document.__class__) else None
    # parent is document or header
    if t is None:
        try:t=parent.add_table(rows=rows,cols=len(widths))
        except TypeError:t=parent.add_table(rows=rows,cols=len(widths),width=Mm(sum(widths)))
    t.alignment=WD_TABLE_ALIGNMENT.CENTER;t.autofit=False
    for i,w in enumerate(widths):t.columns[i].width=Mm(w)
    for row in t.rows:
        for c,w in zip(row.cells,widths):c.width=Mm(w);c.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
    borders(t,sz=5 if border else 0)
    m=xml(t._tbl.tblPr,'w:tblCellMar')
    for n,v in [('top',30),('bottom',30),('left',110),('right',110)]:xml(m,'w:'+n,**{'w:w':v,'w:type':'dxa'})
    return t
def height(row,mm):
    row.height=Mm(mm);row.height_rule=WD_ROW_HEIGHT_RULE.AT_LEAST
    xml(row._tr.get_or_add_trPr(),'w:cantSplit')
def para(d,s,size=10,bold=False,color=INK,align=None):
    p=d.add_paragraph(s);pformat(p,size,bold,color,align);return p
def gap(d,pt=3):
    p=para(d,'',pt);p.paragraph_format.line_spacing=Pt(pt)
def section(d,s):
    t=table(d,[182],border=False);shade(t.cell(0,0),BLUE);write(t.cell(0,0),s.upper(),9.5,True,'FFFFFF');height(t.rows[0],5.3)
