"""Exercise the SQL runner's refusal paths without starting or contacting a server."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import test_pilot_security as pilot


class IsolationTests(unittest.TestCase):
    def test_inherited_settings_stop_before_startup(self):
        for setting in ('PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER',
                        'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS', 'DATABASE_URL', 'SUPABASE_DB_URL'):
            with self.subTest(setting=setting), patch.dict(os.environ, {setting: 'synthetic'}, clear=True):
                with patch.object(pilot.subprocess, 'run') as start, patch.object(pilot.psycopg, 'connect') as connect:
                    with self.assertRaisesRegex(RuntimeError, 'inherited database settings'):
                        pilot.run()
                    start.assert_not_called()
                    connect.assert_not_called()

    def test_wrong_server_stops_before_destructive_suite(self):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder) / 'data'
            data.mkdir()
            identity = ('127.0.0.1', 54321, 'postgres', 'pilot_test_admin', '127.0.0.1', '', str(data))
            db = Mock()
            db.execute.return_value.fetchone.return_value = identity
            pilot.require_disposable_cluster(db, data, 54321)
            for index, value in enumerate(('192.0.2.1', 54322, 'other', 'other', '*', '/tmp', folder)):
                with self.subTest(field=index):
                    db.reset_mock()
                    row = list(identity)
                    row[index] = value
                    db.execute.return_value.fetchone.return_value = tuple(row)
                    with self.assertRaisesRegex(RuntimeError, 'outside the disposable'):
                        pilot.tests(db, data, 54321)
                    db.execute.assert_called_once()
                    self.assertIn('inet_server_addr()', db.execute.call_args.args[0])


if __name__ == '__main__':
    unittest.main()
