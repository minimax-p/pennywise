import type { Config } from "tailwindcss";

const config: Config = {
	darkMode: ["class"],
	content: [
		"./pages/**/*.{js,ts,jsx,tsx,mdx}",
		"./components/**/*.{js,ts,jsx,tsx,mdx}",
		"./app/**/*.{js,ts,jsx,tsx,mdx}",
		// Shared class names, like the colors for needs and wants in lib/kinds.ts
		"./lib/**/*.{js,ts,jsx,tsx}",
	],
	theme: {
    	extend: {
    		colors: {
    			background: 'hsl(var(--background))',
    			foreground: 'hsl(var(--foreground))',
    			card: {
    				DEFAULT: 'hsl(var(--card))',
    				foreground: 'hsl(var(--card-foreground))'
    			},
    			popover: {
    				DEFAULT: 'hsl(var(--popover))',
    				foreground: 'hsl(var(--popover-foreground))'
    			},
    			primary: {
    				DEFAULT: 'hsl(var(--primary))',
    				foreground: 'hsl(var(--primary-foreground))',
    				lip: 'hsl(var(--primary-lip))',
    				soft: 'hsl(var(--primary-soft))'
    			},
    			spend: {
    				DEFAULT: 'hsl(var(--spend))',
    				ink: 'hsl(var(--spend-ink))',
    				soft: 'hsl(var(--spend-soft))'
    			},
    			income: {
    				DEFAULT: 'hsl(var(--income))',
    				ink: 'hsl(var(--income-ink))',
    				soft: 'hsl(var(--income-soft))'
    			},
    			move: {
    				DEFAULT: 'hsl(var(--move))',
    				ink: 'hsl(var(--move-ink))',
    				soft: 'hsl(var(--move-soft))'
    			},
    			sun: {
    				DEFAULT: 'hsl(var(--sun))',
    				ink: 'hsl(var(--sun-ink))',
    				soft: 'hsl(var(--sun-soft))'
    			},
    			coin: 'hsl(var(--coin))',
    			secondary: {
    				DEFAULT: 'hsl(var(--secondary))',
    				foreground: 'hsl(var(--secondary-foreground))'
    			},
    			muted: {
    				DEFAULT: 'hsl(var(--muted))',
    				foreground: 'hsl(var(--muted-foreground))'
    			},
    			accent: {
    				DEFAULT: 'hsl(var(--accent))',
    				foreground: 'hsl(var(--accent-foreground))'
    			},
    			destructive: {
    				DEFAULT: 'hsl(var(--destructive))',
    				foreground: 'hsl(var(--destructive-foreground))',
    				lip: 'hsl(var(--destructive-lip))'
    			},
    			border: 'hsl(var(--border))',
    			input: 'hsl(var(--input))',
    			ring: 'hsl(var(--ring))',
    			chart: {
    				spend: 'hsl(var(--chart-spend))',
    				income: 'hsl(var(--chart-income))',
    				'1': 'hsl(var(--chart-1))',
    				'2': 'hsl(var(--chart-2))',
    				'3': 'hsl(var(--chart-3))',
    				'4': 'hsl(var(--chart-4))',
    				'5': 'hsl(var(--chart-5))'
    			},
    			sidebar: {
    				DEFAULT: 'hsl(var(--sidebar-background))',
    				foreground: 'hsl(var(--sidebar-foreground))',
    				primary: 'hsl(var(--sidebar-primary))',
    				'primary-foreground': 'hsl(var(--sidebar-primary-foreground))',
    				accent: 'hsl(var(--sidebar-accent))',
    				'accent-foreground': 'hsl(var(--sidebar-accent-foreground))',
    				border: 'hsl(var(--sidebar-border))',
    				ring: 'hsl(var(--sidebar-ring))'
    			}
    		},
    		borderRadius: {
    			lg: 'var(--radius)',
    			md: 'calc(var(--radius) - 4px)',
    			sm: 'calc(var(--radius) - 8px)'
    		},
    		keyframes: {
    			'accordion-down': {
    				from: {
    					height: '0'
    				},
    				to: {
    					height: 'var(--radix-accordion-content-height)'
    				}
    			},
    			'accordion-up': {
    				from: {
    					height: 'var(--radix-accordion-content-height)'
    				},
    				to: {
    					height: '0'
    				}
    			}
    		},
    		animation: {
    			'accordion-down': 'accordion-down 0.2s ease-out',
    			'accordion-up': 'accordion-up 0.2s ease-out'
    		},
			fontFamily: {
				sans: ['var(--font-nunito)', 'ui-rounded', 'system-ui', 'sans-serif'],
				display: ['var(--font-fredoka)', 'var(--font-nunito)', 'ui-rounded', 'system-ui', 'sans-serif'],
				mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
			},
    	}
    },
	plugins: [require("tailwindcss-animate")],
};
export default config;
