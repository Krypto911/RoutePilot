/*
The contents of this file are subject to the Common Public Attribution License Version
1.0 (the “License”); you may not use this file except in compliance with the License.
You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
been added to cover use of software over a computer network and provide for limited
attribution for the Original Developer. In addition, Exhibit A has been modified to be
consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
WARRANTY OF ANY KIND, either express or implied. See the License for the specific
language governing rights and limitations under the License.
The Original Code is RoutePilot.
The Initial Developer of the Original Code is Krypto911. All portions of the code
written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
*/
/** Stable pure-function acceptance entry point. Feature modules have no startup side effects. */
export { initialState, demoState, dashboard } from './state.mjs';
export * from './trips.mjs';
export * from './location.mjs';
export * from './facilities.mjs';
export * from './hos.mjs';
export * from './assistant.mjs';
export * from './voice.mjs';
export * from './documents.mjs';
export * from './settings.mjs';
