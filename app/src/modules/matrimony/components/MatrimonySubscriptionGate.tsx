import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import functions from '@react-native-firebase/functions';
import firestore from '@react-native-firebase/firestore';
import RazorpayCheckout from 'react-native-razorpay';
import {
  Bell,
  CheckCircle2,
  ChevronLeft,
  Crown,
  Heart,
  HeartHandshake,
  Lock,
  MessageCircle,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react-native';
import { useAuth } from '../../../context/AuthContext';
import { useChurch } from '../../../context/ChurchContext';

interface MatrimonySubscriptionGateProps {
  mode?: 'member' | 'admin';
  churchName?: string;
  onBack?: () => void;
  onSubscribed?: () => void;
}

const DEFAULT_MONTHLY_INR = 1; // TEMP TEST (revert to 299 after test)
const DEFAULT_ANNUAL_INR = 1; // TEMP TEST (revert to 1999 after test)

const MATRIMONY_FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Church-Verified Profiles',
    description: 'Every member profile is verified with authentic church membership & moderation.',
    color: '#059669',
    bg: '#ECFDF5',
  },
  {
    icon: Users,
    title: 'Smart Partner Matching',
    description: 'Discover compatible Christian matches with rich preference & denomination filters.',
    color: '#1a2d5a',
    bg: '#EFF6FF',
  },
  {
    icon: Heart,
    title: 'Interests & Shortlists',
    description: 'Send, accept, or manage marriage interests and save shortlisted profiles privately.',
    color: '#DC2626',
    bg: '#FEF2F2',
  },
  {
    icon: Lock,
    title: 'Photo & Contact Privacy',
    description: 'Members control who can view their photos and contact details with request approvals.',
    color: '#7C3AED',
    bg: '#F5F3FF',
  },
  {
    icon: MessageCircle,
    title: 'Private E2EE Chat',
    description: 'Safe, end-to-end encrypted messaging once an interest is mutually accepted.',
    color: '#0284C7',
    bg: '#F0F9FF',
  },
  {
    icon: Bell,
    title: 'Daily & Weekly Match Digests',
    description: 'Automated push notifications for new compatible matches and activity updates.',
    color: '#D97706',
    bg: '#FFFBEB',
  },
  {
    icon: Search,
    title: 'Profile ID & Advanced Search',
    description: 'Search directly by Matrimony Profile ID, education, location, and mother tongue.',
    color: '#0F766E',
    bg: '#F0FDFA',
  },
  {
    icon: Sparkles,
    title: 'Admin Moderation & Plans',
    description: 'Centralized approval workflow, abuse reporting, and flexible membership plans.',
    color: '#B45309',
    bg: '#FEF3C7',
  },
];

export default function MatrimonySubscriptionGate({
  mode = 'member',
  churchName,
  onBack,
  onSubscribed,
}: MatrimonySubscriptionGateProps) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const { user, member } = useAuth();
  const { activeChurch, setChurchId } = useChurch();

  const [selectedPlan, setSelectedPlan] = useState<'annual' | 'monthly'>('annual');
  const [monthlyPriceInr, setMonthlyPriceInr] = useState<number>(DEFAULT_MONTHLY_INR);
  const [annualPriceInr, setAnnualPriceInr] = useState<number>(DEFAULT_ANNUAL_INR);
  const [processing, setProcessing] = useState<boolean>(false);

  const resolvedChurchId = activeChurch?.id || member?.churchId || '';
  const resolvedChurchName = churchName || activeChurch?.name || 'your church';
  const activeAmountInr = selectedPlan === 'annual' ? annualPriceInr : monthlyPriceInr;

  useEffect(() => {
    let mounted = true;
    firestore()
      .collection('platform_config')
      .doc('matrimony_subscription')
      .get()
      .then((snap) => {
        if (!mounted || !snap.exists) return;
        const data = snap.data() || {};
        const monthly = Number(data.monthlyPriceInr);
        const annual = Number(data.annualPriceInr);
        if (Number.isFinite(monthly) && monthly >= 1) setMonthlyPriceInr(Math.round(monthly));
        if (Number.isFinite(annual) && annual >= 1) setAnnualPriceInr(Math.round(annual));
      })
      .catch(() => {
        // Fallback to default pricing silently
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (navigation?.canGoBack?.()) {
      navigation.goBack();
    }
  };

  const handleSubscribe = async () => {
    if (processing) return;
    if (!user) {
      Alert.alert('Sign In Required', 'Please sign in before subscribing to WeChristian Matrimony.');
      return;
    }
    if (!resolvedChurchId) {
      Alert.alert('Church Required', 'Please select your church before activating a Matrimony subscription.');
      return;
    }

    setProcessing(true);
    try {
      const createOrderFn = functions().httpsCallable('createChurchMatrimonyOrder');
      const orderRes = await createOrderFn({
        churchId: resolvedChurchId,
        planId: selectedPlan,
      });

      const orderData = (orderRes.data || {}) as any;
      if (!orderData.orderId || !orderData.keyId) {
        throw new Error('Could not initialize payment order. Please try again.');
      }

      const prefillName = member?.firstName
        ? `${member.firstName} ${member.lastName || ''}`.trim()
        : user?.displayName || '';

      const options = {
        description: `Matrimony Platform (${selectedPlan === 'annual' ? 'Annual' : 'Monthly'}) - ${resolvedChurchName}`,
        image: activeChurch?.theme?.logoUrl || 'https://cdn-icons-png.flaticon.com/512/8662/8662584.png',
        currency: orderData.currency || 'INR',
        key: orderData.keyId,
        amount: orderData.amount || activeAmountInr * 100,
        name: 'WeChristian Matrimony',
        order_id: orderData.orderId,
        prefill: {
          email: user?.email || '',
          contact: user?.phoneNumber || member?.phone || '',
          name: prefillName,
        },
        theme: { color: '#1a2d5a' },
      };

      let paymentData: any;
      try {
        paymentData = await RazorpayCheckout.open(options);
      } catch (payErr: any) {
        const desc = typeof payErr?.description === 'string' ? payErr.description : '';
        const isCancelled =
          (payErr?.code === 0 || payErr?.code === 2) &&
          (desc.toLowerCase().includes('cancel') || desc.includes('payment_authentication'));
        if (!isCancelled) {
          let message = desc || 'Payment could not be completed. Please try again.';
          if (desc.startsWith('{')) {
            try {
              const parsed = JSON.parse(desc);
              if (parsed?.error?.description) {
                message = parsed.error.description;
              }
            } catch {
              // ignore JSON parse errors
            }
          }
          Alert.alert('Payment Failed', message);
        }
        return;
      }

      const verifyFn = functions().httpsCallable('verifyChurchMatrimonySubscription');
      const verifyRes = await verifyFn({
        razorpay_payment_id: paymentData.razorpay_payment_id,
        razorpay_order_id: paymentData.razorpay_order_id,
        razorpay_signature: paymentData.razorpay_signature,
        churchId: resolvedChurchId,
        planId: selectedPlan,
      });

      const verifyData = (verifyRes.data || {}) as any;
      if (!verifyData.success) {
        throw new Error(verifyData.message || 'Payment verification failed.');
      }

      // Refresh ChurchContext so Matrimony unlocks immediately for this church
      await setChurchId(resolvedChurchId);
      if (onSubscribed) {
        onSubscribed();
      }

      Alert.alert(
        'Matrimony Unlocked!',
        `Full Matrimony access is now active for ${resolvedChurchName}. All church members can now use WeChristian Matrimony.`
      );
    } catch (err: any) {
      Alert.alert(
        'Subscription Error',
        err?.message || 'Unable to process your subscription right now. Please try again.'
      );
    } finally {
      setProcessing(false);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#1a2d5a" />

      {/* Standardized Navy Hero Header */}
      <View style={[styles.hero, { paddingTop: Math.max(insets.top, 8) + 8 }]}>
        <View style={styles.heroRow}>
          <TouchableOpacity
            onPress={handleBack}
            style={styles.backRow}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <ChevronLeft size={20} color="#fff" style={{ marginLeft: -6, marginRight: 2 }} />
            <Text style={styles.backTxt}>Back</Text>
          </TouchableOpacity>
          <Text style={styles.heroDivider}>|</Text>
          <Text style={styles.heroTitle} numberOfLines={1} adjustsFontSizeToFit>
            We Christian Matrimony
          </Text>
        </View>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom + 28, 36) }]}
      >
        {/* Lock Banner Card */}
        <View style={styles.bannerCard}>
          <View style={styles.bannerAccentBar} />
          <View style={styles.bannerIconWrap}>
            <HeartHandshake size={32} color="#1a2d5a" strokeWidth={2} />
            <View style={styles.lockPill}>
              <Lock size={12} color="#FFFFFF" strokeWidth={2.6} />
            </View>
          </View>

          <Text style={styles.bannerTitle}>Subscription Required</Text>
          <Text style={styles.bannerSub}>
            Your church does not have access to the Matrimony platform. Please subscribe to unlock this feature.
          </Text>

          <View style={styles.statusChip}>
            <Crown size={14} color="#B45309" />
            <Text style={styles.statusChipTxt}>
              {mode === 'admin'
                ? 'Church License: Not Active'
                : 'Available After Church Subscription'}
            </Text>
          </View>
        </View>

        {/* Feature Preview List */}
        <Text style={styles.sectionHeading}>Included Matrimony Features</Text>
        <Text style={styles.sectionSub}>
          Preview what your church members unlock with an active Matrimony license.
        </Text>

        <View style={styles.featuresList}>
          {MATRIMONY_FEATURES.map((feat, idx) => {
            const Icon = feat.icon;
            return (
              <View key={`mat_feat_${idx}`} style={styles.featureCard}>
                <View style={[styles.featureIconBox, { backgroundColor: feat.bg }]}>
                  <Icon size={20} color={feat.color} strokeWidth={2.2} />
                </View>
                <View style={styles.featureTextWrap}>
                  <Text style={styles.featureTitle}>{feat.title}</Text>
                  <Text style={styles.featureDesc}>{feat.description}</Text>
                </View>
                <View style={styles.featureLockBadge}>
                  <Lock size={13} color="#64748B" />
                </View>
              </View>
            );
          })}
        </View>

        {/* Plan Selector */}
        <Text style={styles.sectionHeading}>Choose Your Church License Plan</Text>
        <Text style={styles.sectionSub}>
          Activates Matrimony exclusively for {resolvedChurchName}. Secured by Razorpay.
        </Text>

        <View style={styles.plansRow}>
          <TouchableOpacity
            style={[styles.planCard, selectedPlan === 'annual' && styles.planCardActive]}
            onPress={() => setSelectedPlan('annual')}
            activeOpacity={0.85}
          >
            <View style={styles.bestValueBadge}>
              <Text style={styles.bestValueTxt}>BEST VALUE</Text>
            </View>
            <View style={styles.planTopRow}>
              <Text style={[styles.planName, selectedPlan === 'annual' && styles.planNameActive]}>
                Annual
              </Text>
              {selectedPlan === 'annual' ? (
                <CheckCircle2 size={18} color="#1a2d5a" />
              ) : null}
            </View>
            <Text style={styles.planPrice}>₹{annualPriceInr.toLocaleString('en-IN')}</Text>
            <Text style={styles.planCycle}>per year · full church access</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.planCard, selectedPlan === 'monthly' && styles.planCardActive]}
            onPress={() => setSelectedPlan('monthly')}
            activeOpacity={0.85}
          >
            <View style={styles.planTopRow}>
              <Text style={[styles.planName, selectedPlan === 'monthly' && styles.planNameActive]}>
                Monthly
              </Text>
              {selectedPlan === 'monthly' ? (
                <CheckCircle2 size={18} color="#1a2d5a" />
              ) : null}
            </View>
            <Text style={styles.planPrice}>₹{monthlyPriceInr.toLocaleString('en-IN')}</Text>
            <Text style={styles.planCycle}>per month · full church access</Text>
          </TouchableOpacity>
        </View>

        {/* CTA Footer */}
        <View style={styles.ctaBox}>
          <TouchableOpacity
            style={[styles.primaryBtn, processing && { opacity: 0.7 }]}
            onPress={handleSubscribe}
            activeOpacity={0.85}
            disabled={processing}
          >
            {processing ? (
              <ActivityIndicator size="small" color="#1a2d5a" />
            ) : (
              <>
                <Crown size={17} color="#1a2d5a" />
                <Text style={styles.primaryBtnTxt}>
                  {mode === 'admin'
                    ? `Subscribe & Unlock (₹${activeAmountInr.toLocaleString('en-IN')})`
                    : `Subscribe for ${resolvedChurchName} (₹${activeAmountInr.toLocaleString('en-IN')})`}
                </Text>
              </>
            )}
          </TouchableOpacity>

          <Text style={styles.secureTxt}>
            Secured by Razorpay · Covenant Synergy · Instant Activation
          </Text>

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={handleBack}
            activeOpacity={0.8}
            disabled={processing}
          >
            <Text style={styles.secondaryBtnTxt}>Go Back</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#EDE8DC',
  },
  hero: {
    backgroundColor: '#1a2d5a',
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    paddingHorizontal: 16,
    paddingBottom: 14,
    marginBottom: 8,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  heroDivider: {
    color: '#FFFFFF',
    fontSize: 20,
    opacity: 0.4,
    marginHorizontal: 8,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 19,
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    fontWeight: '600',
    letterSpacing: -0.4,
    flexShrink: 1,
  },
  scrollContent: {
    padding: 16,
  },
  bannerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    alignItems: 'center',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(26,45,90,0.09)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
    marginBottom: 20,
  },
  bannerAccentBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 5,
    backgroundColor: '#C9A84C',
  },
  bannerIconWrap: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#EFF6FF',
    borderWidth: 2,
    borderColor: '#BFDBFE',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    marginBottom: 12,
  },
  lockPill: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#1a2d5a',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerTitle: {
    fontSize: 20,
    fontWeight: '800',
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    color: '#1a2d5a',
    textAlign: 'center',
    marginBottom: 6,
  },
  bannerSub: {
    fontSize: 13.5,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 14,
  },
  bannerBold: {
    fontWeight: '700',
    color: '#0F172A',
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF3C7',
    borderColor: '#FDE68A',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  statusChipTxt: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
  sectionHeading: {
    fontSize: 17,
    fontWeight: '800',
    color: '#1a2d5a',
    marginBottom: 2,
  },
  sectionSub: {
    fontSize: 12.5,
    color: '#64748B',
    marginBottom: 12,
  },
  featuresList: {
    gap: 10,
    marginBottom: 20,
  },
  featureCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 13,
    borderWidth: 1,
    borderColor: 'rgba(26,45,90,0.08)',
    opacity: 0.92,
  },
  featureIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  featureTextWrap: {
    flex: 1,
    paddingRight: 8,
  },
  featureTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 2,
  },
  featureDesc: {
    fontSize: 12,
    color: '#64748B',
    lineHeight: 17,
  },
  featureLockBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  plansRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 18,
  },
  planCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1.5,
    borderColor: 'rgba(26,45,90,0.12)',
    position: 'relative',
    overflow: 'hidden',
  },
  planCardActive: {
    borderColor: '#C9A84C',
    backgroundColor: '#FFFDF5',
    shadowColor: '#C9A84C',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 3,
  },
  bestValueBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#1a2d5a',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    marginBottom: 6,
  },
  bestValueTxt: {
    color: '#FDE68A',
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  planName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#475569',
  },
  planNameActive: {
    color: '#1a2d5a',
  },
  planPrice: {
    fontSize: 22,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 2,
  },
  planCycle: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '500',
  },
  secureTxt: {
    fontSize: 11.5,
    color: '#64748B',
    textAlign: 'center',
    fontWeight: '600',
    marginTop: 2,
    marginBottom: 2,
  },
  ctaBox: {
    gap: 10,
  },
  primaryBtn: {
    backgroundColor: '#C9A84C',
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    shadowColor: '#C9A84C',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  primaryBtnTxt: {
    color: '#1a2d5a',
    fontSize: 14.5,
    fontWeight: '800',
  },
  memberNotice: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  memberNoticeTxt: {
    fontSize: 13,
    color: '#334155',
    textAlign: 'center',
    lineHeight: 19,
    fontWeight: '600',
  },
  secondaryBtn: {
    backgroundColor: '#1a2d5a',
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
