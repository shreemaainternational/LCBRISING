import unittest
from worker import normalize, subtotal, metric
class AuditTests(unittest.TestCase):
    def fixture(self):
        return {'club_id':'club','crm':[{'id':'a','club_id':'club','lions_report_id':'SA-1','lions_status':'submitted'}],
                'portal':[{'club_id':'club','activity_id':'a','service_activity_id':'SA-1','end_date':'2026-08-01','status':'Draft','report_complete':False,'people_served':100},
                          {'club_id':'club','service_activity_id':'SA-2','end_date':'2026-08-02','status':'Reported','report_complete':True,'people_served':5}]}
    def test_draft_not_reported(self):
        rs,notes=normalize(self.fixture(),'2026-07-01','2027-06-30')
        self.assertEqual(subtotal(rs,'people_served'),'5')
        self.assertTrue(any('CRM submitted' in n for n in notes))
    def test_cross_club(self):
        s=self.fixture();s['portal'][0]['club_id']='other'
        with self.assertRaises(ValueError):normalize(s,'2026-07-01','2027-06-30')
    def test_duplicate(self):
        s=self.fixture();s['portal'].append(s['portal'][0])
        with self.assertRaises(ValueError):normalize(s,'2026-07-01','2027-06-30')
    def test_imported_zero_unknown(self):
        self.assertIsNone(metric({'people_served':0},'people_served'))
    def test_unlinked_photo(self):
        s=self.fixture();s['crm'][0]['lions_report_id']='SA-other'
        rs,notes=normalize(s,'2026-07-01','2027-06-30')
        self.assertFalse(rs[0]['crm'])
if __name__=='__main__':unittest.main()
