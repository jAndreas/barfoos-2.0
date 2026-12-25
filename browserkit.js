'use strict';

import { extend, Composition, isMobileDevice } from './toolkit.js';
import { doc, win } from './domkit.js';
import Mediator from './mediator.js';
import LogTools from './logtools.js';

const SETTLE_AT = [ 0, 150, 450, 1000 ];		//	ms after a turn at which the page is put back where it belongs (settleViewport)

/*****************************************************************************************************
 * Class BrowserKit provides basic browser event abstraction into BarFoos events
 * Any Browser related task will be handled here
 *****************************************************************************************************/
class BrowserKit extends Composition( LogTools, Mediator ) {
	constructor() {
		super( ...arguments );

		extend( this ).with({
			mouseMoveHandlers:	[ ],
			DOMreadyHandlers:	[ ],
			skipHashChange:		false,
			steady:				false			//	steadyViewport.appEvents: after a turn the page is put back where it belongs
		});

		this._boundMouseMove = this.mousemove.bind( this );

		this.init();
	}

	async init() {
		doc.onreadystatechange = () => {
			if( doc.readyState === 'complete' ) {
				this.fire( 'DOMReady.appEvents' );

				for( let cb of this.DOMreadyHandlers ) {
					cb.call( this, true );
				}

				delete this.DOMreadyHandlers;
			}
		}

		win.addEventListener( 'focus', this.focusin.bind( this ), false );
		win.addEventListener( 'blur', this.focusout.bind( this ), false );
		doc.addEventListener( 'focusin', this.focusin.bind( this ), false );
		doc.addEventListener( 'focusout', this.focusout.bind( this ), false );
		win.addEventListener( 'orientationchange', this.orientationChange.bind( this ), false );
		win.addEventListener( 'resize', this.resize.bind( this ), false );

		if( win.visualViewport ) {
			win.visualViewport.addEventListener( 'resize', this.visibleAreaChange.bind( this ), false );
			win.visualViewport.addEventListener( 'scroll', this.visibleAreaChange.bind( this ), false );
		}

		win.addEventListener( 'hashchange', this.hashChange.bind( this ), false );
		win.addEventListener( 'keydown', this.keydown.bind( this ), false );
		win.addEventListener( 'keydown', this.keyup.bind( this ), false );
		win.addEventListener( 'beforeunload', this.beforeunload.bind( this ), false );
		doc.addEventListener( 'visibilitychange', this.visibilityChange.bind( this ), false );
		//doc.addEventListener( 'mousewheel', this.mousewheel.bind( this ), false );
		doc.addEventListener( 'mousedown', this.mousedown.bind( this ), false );

		if( isMobileDevice ) {
			doc.addEventListener( 'touchend', this.mouseup.bind( this ), false );
		} else {
			doc.addEventListener( 'mouseup', this.mouseup.bind( this ), false );
		}

		this.on( 'waitForDOM.appEvents', this.waitForDOM, this );
		this.on( 'pushMouseMoveListener.appEvents', this.pushMouseMoveListener, this );
		this.on( 'removeMouseMoveListener.appEvents', this.removeMouseMoveListener, this );

		this.on( 'isAppHidden.appEvents', () => doc.hidden );
		this.on( 'isAppFocused.appEvents', () => doc.hasFocus() );
		this.on( 'getHash.appEvents', () => {
			const	query		= win.location.hash.indexOf( '?' ),
					urlParam	= query > -1 ? new win.URLSearchParams( win.location.hash.slice( 1, query ) ) : new win.URLSearchParams( win.location.hash.slice( 1 ) );

			return urlParam;
		});
		this.on( 'setHash.appEvents', newHash => {
			this.skipHashChange		= true;
			win.location.hash		= newHash || '';
		});
		this.on( 'getParams.appEvents', () => new win.URLSearchParams( win.location.search ) );
		this.on( 'getParamsFromHash.appEvents', () => {
			const	query		= win.location.hash.indexOf( '?' ),
					urlParam	= query > -1 ? new win.URLSearchParams( win.location.hash.slice( query ) ) : new win.URLSearchParams( win.location.hash.slice( 1 ) );

			return urlParam;
		});

		// ── Navigation (Ring 0) ──────────────────────────────────────────────
		// Modules must never touch win.open / win.location themselves — see
		// critical-gotchas #11. These are the sanctioned accessors.

		// Read-only snapshot of the current location. Returns a plain object so a
		// module can never mutate the real Location through the reference.
		this.on( 'getLocation.appEvents', () => ({
			href:		win.location.href,
			origin:		win.location.origin,
			protocol:	win.location.protocol,
			host:		win.location.host,
			hostname:	win.location.hostname,
			pathname:	win.location.pathname,
			search:		win.location.search,
			hash:		win.location.hash
		}));

		// Navigate the current tab. `replace: true` swaps the history entry
		// instead of pushing a new one.
		this.on( 'navigate.appEvents', ({ url = '', replace = false } = { }) => {
			if(!url ) {
				this.error( 'navigate.appEvents requires a url.' );
				return false;
			}

			replace ? win.location.replace( url ) : win.location.assign( url );

			return true;
		});

		// Open a new window/tab. Returns the handle, because callers legitimately
		// need it (BTCPay/Stripe checkout opens 'about:blank' up-front to survive
		// popup blockers, then assigns the real url once the server answers).
		//
		// `features` MUST default to empty. Passing any windowFeatures string has two
		// consequences that together break exactly this flow:
		//
		//   1. Firefox's browser.link.open_newwindow.restriction defaults to 2, which
		//      means window.open WITH features opens a real popup *window* while
		//      without features it opens a *tab*. The popup blocker targets windows.
		//   2. 'noopener' makes window.open() return null per spec. The checkout flows
		//      keep the handle to assign the real url later; a null handle sends them
		//      down their fallback branch, which opens AFTER an await — outside the
		//      user gesture, and therefore blocked.
		//
		// Pass features explicitly only where a genuine popup window is wanted.
		this.on( 'openWindow.appEvents', ({ url = '', target = '_blank', features = '', focus = false } = { }) => {
			let handle = win.open( url, target, features );

			if( handle && focus ) {
				handle.focus();
			}

			return handle;
		});

		// ── Local storage (Ring 0) ───────────────────────────────────────────
		// Modules must never touch win.localStorage directly. Values are JSON
		// encoded/decoded here, and every access is guarded: storage throws in
		// Safari private mode and once the quota is exhausted, and a legacy value
		// that is not valid JSON would throw on read. Failures fall back rather
		// than propagate — losing a cached preference must never break a module.
		this.on( 'getStorage.appEvents', ({ key = '', fallback = null } = { }) => {
			try {
				let raw = win.localStorage.getItem( key );

				return raw === null ? fallback : JSON.parse( raw );
			} catch( ex ) {
				this.error( `getStorage.appEvents "${ key }": ${ ex.message }` );
				return fallback;
			}
		});

		this.on( 'setStorage.appEvents', ({ key = '', value = null } = { }) => {
			try {
				win.localStorage.setItem( key, JSON.stringify( value ) );

				return true;
			} catch( ex ) {
				this.error( `setStorage.appEvents "${ key }": ${ ex.message }` );
				return false;
			}
		});

		this.on( 'removeStorage.appEvents', ({ key = '' } = { }) => {
			try {
				win.localStorage.removeItem( key );

				return true;
			} catch( ex ) {
				this.error( `removeStorage.appEvents "${ key }": ${ ex.message }` );
				return false;
			}
		});

		// ── Clipboard (Ring 0) ───────────────────────────────────────────────
		// Puts a text on the system clipboard. Answers a Promise<boolean>: did it get there.
		// Call it with fireSync() from inside the click/tap handler, with no await before it:
		// the browser grants the clipboard only in the user gesture's own turn (the write is
		// started synchronously here; only its result is awaited). Without the async API — an
		// old browser, a page not served over https — it falls back to a hidden field and
		// execCommand, which works in the same gesture.
		this.on( 'copyText.appEvents', ({ text = '' } = { }) => this.copyText( String( text ) ) );

		// ── Media queries (Ring 0) ───────────────────────────────────────────
		// Arbitrary one-shot query. For the standard breakpoints prefer the
		// res360/res480/res480wide/res720 watchers Component already exposes,
		// together with its mediaChanged() hook.
		this.on( 'matchMedia.appEvents', ( query = '' ) => query ? win.matchMedia( query ).matches : false );

		// What the user really sees of the page: a virtual keyboard covers the rest, and neither vh, dvh nor a
		// media query tells of it. { width, height, top } in CSS px, `top` from the layout viewport's upper edge.
		// Every change is told as appVisibleAreaChange.appEvents with the same payload.
		this.on( 'getVisibleArea.appEvents', this.visibleArea, this );

		// steadyViewport.appEvents { on = true }: an app asks that the page be put back where it belongs after
		// every turn of the device (settleViewport). Off unless asked for.
		this.on( 'steadyViewport.appEvents', ({ on = true } = { } ) => { this.steady = Boolean( on ); }, this );

		// onbeforeunload
		// resize
		// scroll
	}

	async copyText( text ) {
		if( win.navigator.clipboard && win.isSecureContext ) {
			try {
				await win.navigator.clipboard.writeText( text );

				return true;
			} catch( ex ) {
				this.log( `copyText.appEvents: the clipboard refused (${ ex.message || ex }) — trying the field` );
			}
		}

		// A detached field that never shows: selected, copied, removed again.
		let field = doc.createElement( 'textarea' );

		field.value = text;
		field.setAttribute( 'readonly', '' );
		field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';

		try {
			doc.body.appendChild( field );
			field.select();
			field.setSelectionRange( 0, text.length );

			return doc.execCommand( 'copy' );
		} catch( ex ) {
			this.error( `copyText.appEvents: ${ ex.message || ex }` );

			return false;
		} finally {
			field.remove();
		}
	}

	waitForDOM( event ) {
		return doc.readyState === 'complete' || new Promise( ( res, rej ) => {
			this.DOMreadyHandlers.push( () => { res( doc.readyState ); } );
		});
	}

	pushMouseMoveListener( fnc ) {
		if( typeof fnc === 'function' ) {
			if( this.mouseMoveHandlers.indexOf( fnc ) === -1 ) {
				this.mouseMoveHandlers.push( fnc );
			}
		} else {
			this.error( `Parameter "fnc" must be of type Function, received ${ fnc } instead.` );
		}

		if( this.mouseMoveHandlers.length === 1 ) {
			doc.addEventListener( 'mousemove', this._boundMouseMove, false );
			doc.addEventListener( 'touchmove', this._boundMouseMove, false );
		}

		return fnc;
	}

	removeMouseMoveListener( fnc ) {
		if( typeof fnc === 'function' ) {
			this.mouseMoveHandlers.splice( this.mouseMoveHandlers.indexOf( fnc ), 1 );
		} else {
			this.error( `Parameter "fnc" must be of type Function, received ${ fnc } instead.` );
		}

		if( this.mouseMoveHandlers.length === 0 ) {
			doc.removeEventListener( 'mousemove', this._boundMouseMove );
			doc.removeEventListener( 'touchmove', this._boundMouseMove );
		}
	}

	loadImage( url ) {
		try {
			return fetch( url ).then( res => res.blob() ).then( blob => URL.createObjectURL( blob ) );
		} catch ( ex ) {
			this.log( `Error: ${ ex.message }` );
			return false;
		}
	}

	visibilityChange( event ) {
		this.fire( 'appVisibilityChange.appEvents', !doc.hidden );
	}

	orientationChange( event ) {
		this.steady && this.settleViewport();

		win.setTimeout(() => {
			this.fire( 'appOrientationChange.appEvents' );
		}, 100);
	}

	/*
	 *	AFTER A TURN NOTHING OF THE PAGE IS SCROLLED SIDEWAYS (steadyViewport.appEvents; user, 2026-12-25, iOS 18: on an
	 *	iPhone 11 "the whole screen is sometimes 50% negativ to the left (out of viewport). As soon as do a touch
	 *	gesture the content moves into view"). At SETTLE_AT after the turn the window, the document and the body
	 *	stand at 0 sideways (upright and down as they were) — the call is made even at 0: it is what a touch does,
	 *	Safari lays the visible part anew. A DEFENCE, NOT A PROVEN CURE: the fault did not show on the devices we
	 *	could reach (iPhone 16 simulator, iOS 18.6: 20 turns clean with and without this).
	 *
	 *	The same user's iPad "is zoomed in slightly after the rotate and I have to pinch out": NOTHING here takes a
	 *	zoom back, because nothing can — Safari on iOS 18 takes `maximum-scale` in the viewport's meta neither for a
	 *	pinch nor for where the page stands (measured, ~/tools/devicefarm mode zoom).
	 */
	settleViewport() {
		for( let ms of SETTLE_AT ) {
			win.setTimeout( () => this.settleOnce(), ms );
		}
	}

	settleOnce() {
		let root = doc.scrollingElement || doc.documentElement;

		root.scrollLeft		= 0;
		doc.body.scrollLeft	= 0;
		win.scrollTo( 0, win.scrollY );
	}

	resize( event ) {
		this.fire( 'appResize.appEvents' );
	}	

	visibleArea() {
		let view = win.visualViewport;

		return view ? { width: view.width, height: view.height, top: view.offsetTop } : { width: win.innerWidth, height: win.innerHeight, top: 0 };
	}

	visibleAreaChange( event ) {
		this.fire( 'appVisibleAreaChange.appEvents', this.visibleArea() );
	}

	hashChange( event ) {
		if( this.skipHashChange ) {
			this.skipHashChange = false;
		} else {
			this.fire( 'hashChange.appEvents', new win.URLSearchParams( location.hash.slice( 1 ) ) );
		}
	}

	keydown( event ) {
		this.fire( 'down.keys', event.which || event.keyCode );
	}

	keyup( event ) {
		this.fire( 'up.keys', event.which || event.keyCode );
	}

	beforeunload( event ) {
		this.fire( 'beforeUnload.appEvents', event );
	}

	mousemove( event ) {
		for( let fnc of this.mouseMoveHandlers ) {
			fnc( event );
		}
	}

	focusin( event ) {
		this.fire( 'appFocusChange.appEvents', doc.hasFocus() );
	}

	focusout( event ) {
		this.fire( 'appFocusChange.appEvents', doc.hasFocus() );
		this.fire( 'globalFocusOut.appEvents', event );
	}

	/*mousewheel( event ) {
		if( event.wheelDelta / 120 > 0 ) {
			this.fire( 'mouseWheelUp.appEvents' );
		} else {
			this.fire( 'mouseWheelDown.appEvents' );
		}
	}*/

	mousedown( event ) {
		this.fire( 'mousedown.appEvents', event );
	}

	mouseup( event ) {
		this.fire( 'mouseup.appEvents', event );
	}
}
/****************************************** BrowserKit End ******************************************/

export default BrowserKit;
