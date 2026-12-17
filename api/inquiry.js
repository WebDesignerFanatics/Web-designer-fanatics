module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const body = typeof req.body === "string"
      ? JSON.parse(req.body)
      : req.body || {};

    const clean = (value, max) =>
      typeof value === "string"
        ? value.trim().slice(0, max)
        : "";

    const inquiry = {
      full_name: clean(body.name, 150),
      business_name: clean(body.business, 200) || "Not provided",
      email: clean(body.email, 254),
      phone: clean(body.phone, 50),
      service_type: clean(body.need, 200),
      budget: clean(body.budget, 100),
      project_details: clean(body.details, 5000)
    };

    if (
      !inquiry.full_name ||
      !inquiry.service_type ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email)
    ) {
      return res.status(400).json({
        error: "Please complete the required fields."
      });
    }

    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;

    if (!url || !key) {
      return res.status(500).json({
        error: "Server configuration unavailable."
      });
    }

    const response = await fetch(
      `${url}/rest/v1/customer_inquiries`,
      {
        method: "POST",
        headers: {
          "apikey": key,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify(inquiry)
      }
    );

    if (!response.ok) {
      return res.status(500).json({
        error: "Unable to save inquiry."
      });
    }

    return res.status(201).json({
      success: true,
      message: "Your inquiry was received!"
    });

  } catch (error) {
    return res.status(500).json({
      error: "Something went wrong."
    });
  }
};
