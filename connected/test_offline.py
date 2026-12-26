# The contents of this file are subject to the Common Public Attribution License Version
# 1.0 (the “License”); you may not use this file except in compliance with the License.
# You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
# been added to cover use of software over a computer network and provide for limited
# attribution for the Original Developer. In addition, Exhibit A has been modified to be
# consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
# WARRANTY OF ANY KIND, either express or implied. See the License for the specific
# language governing rights and limitations under the License.
# The Original Code is RoutePilot.
# The Initial Developer of the Original Code is Krypto911. All portions of the code
# written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
"""Offline regression tests. No credentials or external calls."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock
from server import Ledger, LIMIT, MAP_LIMIT, RESERVATION, Service, ProviderError, atomic_json, private_json


class Offline(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'usage.json'
        atomic_json(self.path, dict(limit=LIMIT, version=1, charged=0, maps=0, blocked=False))
        self.ledger = Ledger(self.path)
        self.maps = Mock()
        self.voice = Mock()
        self.service = Service(dict(tomtom_free_dedicated=True, expires_at=10**11,
                                    openai_key=None), self.ledger, self.maps, self.voice)

    def test_requires_consent(self):
        with self.assertRaises(ProviderError):
            self.service.execute(dict(kind='route'))
        self.maps.route.assert_not_called()

    def test_expiry(self):
        self.service.config['expires_at'] = 0
        with self.assertRaises(ProviderError):
            self.service.execute(dict(kind='route', consent=True))
        self.maps.route.assert_not_called()

    def test_unknown_voice_cost_blocks_retry(self):
        self.voice.side_effect = ProviderError('Simulated timeout')
        turn = dict(kind='say', text='Demo', consent=True, speak=True)
        self.assertIn('voice_error', self.service.execute(turn))
        self.assertIn('voice_error', self.service.execute(turn))
        self.assertEqual(self.voice.call_count, 1)
        self.assertEqual(Ledger(self.path).read()['charged'], RESERVATION)

    def test_settlement(self):
        self.ledger.reserve()
        self.ledger.settle(350)
        self.assertEqual(self.ledger.read()['charged'], 350)
        self.assertFalse(self.ledger.read()['blocked'])

    def test_map_limit(self):
        data = self.ledger.read()
        data['maps'] = MAP_LIMIT
        atomic_json(self.path, data)
        with self.assertRaises(ProviderError):
            self.ledger.map_call()

    def test_rejects_readable_config(self):
        self.path.chmod(0o644)
        with self.assertRaises(ProviderError):
            private_json(self.path)
